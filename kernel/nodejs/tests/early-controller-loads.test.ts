import { NOOP_LOGGER, type ResourceDefinition } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { ControllerRegistry } from "../src/controller-registry.js";
import { EarlyControllerLoads } from "../src/early-controller-loads.js";

/**
 * The early loads, against the registry they start and the take the init loop
 * joins. Tested below the kernel because when a load starts, and how many run at
 * once, is not observable from a manifest without loads slow enough to race:
 * these drive the registry's own `load` thunks, which hold until released.
 */

const FP = "default";

/** A load thunk that holds until released, and the number of times it ran. */
function gatedLoad() {
  let release!: () => void;
  let fail!: (error: Error) => void;
  const state = {
    runs: 0,
    load: () => {
      state.runs++;
      return new Promise<void>((resolve, reject) => {
        release = resolve;
        fail = reject;
      });
    },
    release: () => release(),
    fail: (error: Error) => fail(error),
  };
  return state;
}

function setup() {
  const registry = new ControllerRegistry();
  const early = new EarlyControllerLoads(() => registry, () => NOOP_LOGGER);
  const register = (kind: string, load: () => Promise<void>) => {
    const [module, name] = kind.split(".");
    registry.registerDefinition({ kind: "Telo.Definition", metadata: { module: module!, name: name! } } as ResourceDefinition);
    registry.registerLazyController(kind, FP, load);
    early.registered(kind, FP);
  };
  return { registry, early, register };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("EarlyControllerLoads", () => {
  it("starts a declared kind's load when its definition registers, and the take joins it", async () => {
    const { registry, early, register } = setup();
    const gate = gatedLoad();
    early.want("Acme.Server", FP);
    register("Acme.Server", gate.load);
    await settle();
    expect(gate.runs).toBe(1);

    const taken = registry.takeLazyController("Acme.Server", FP);
    gate.release();
    await expect(taken).resolves.toBe(true);
    expect(gate.runs).toBe(1);
  });

  it("starts a kind registered before it is declared once it is declared", async () => {
    const { early, register } = setup();
    const gate = gatedLoad();
    register("Acme.Server", gate.load);
    await settle();
    expect(gate.runs).toBe(0);

    early.want("Acme.Server", FP);
    await settle();
    expect(gate.runs).toBe(1);
    gate.release();
    await early.close();
  });

  it("never loads a kind nothing declares", async () => {
    const { early, register } = setup();
    const used = gatedLoad();
    const unused = gatedLoad();
    early.want("Acme.Used", FP);
    register("Acme.Used", used.load);
    register("Acme.Unused", unused.load);
    await settle();
    used.release();
    await early.close();
    expect(unused.runs).toBe(0);
  });

  it("runs at most four early loads at once, starting the next as one settles", async () => {
    const { early, register } = setup();
    const gates = Array.from({ length: 6 }, () => gatedLoad());
    gates.forEach((gate, index) => {
      early.want(`Acme.Kind${index}`, FP);
      register(`Acme.Kind${index}`, gate.load);
    });
    await settle();
    expect(gates.map((gate) => gate.runs)).toEqual([1, 1, 1, 1, 0, 0]);

    gates[1]!.release();
    await settle();
    expect(gates.map((gate) => gate.runs)).toEqual([1, 1, 1, 1, 1, 0]);

    gates[0]!.fail(new Error("unreachable layer"));
    await settle();
    expect(gates.map((gate) => gate.runs)).toEqual([1, 1, 1, 1, 1, 1]);

    for (const gate of gates.slice(2)) gate.release();
    await early.close();
  });

  it("holds a failed early load for the first take, which raises it once and clears it", async () => {
    const { registry, early, register } = setup();
    const failures: Error[] = [];
    early.want("Acme.Server", FP);
    register("Acme.Server", async () => {
      const failure = Object.assign(new Error("no candidate"), { code: "ERR_CONTROLLER_NOT_FOUND" });
      failures.push(failure);
      throw failure;
    });
    await settle();
    await early.close();
    expect(failures).toHaveLength(1);

    await expect(registry.takeLazyController("Acme.Server", FP)).rejects.toBe(failures[0]);
    expect(failures).toHaveLength(1);

    await expect(registry.takeLazyController("Acme.Server", FP)).rejects.toBe(failures[1]);
    expect(failures).toHaveLength(2);
  });

  it("starts nothing for a kind whose early load failed and no take has received", async () => {
    const { early, register } = setup();
    let runs = 0;
    early.want("Acme.Server", FP);
    register("Acme.Server", async () => {
      runs++;
      throw new Error("unreachable layer");
    });
    await settle();
    expect(runs).toBe(1);

    early.want("Acme.Server", FP);
    early.registered("Acme.Server", FP);
    await settle();
    await early.close();
    expect(runs).toBe(1);
  });

  it("hands every take joining a failing early load that one failure, from one attempt", async () => {
    const { registry, early, register } = setup();
    const gate = gatedLoad();
    early.want("Acme.Server", FP);
    register("Acme.Server", gate.load);
    await settle();

    const first = registry.takeLazyController("Acme.Server", FP);
    const second = registry.takeLazyController("Acme.Server", FP);
    const failure = new Error("layer integrity mismatch");
    gate.fail(failure);
    await expect(first).rejects.toBe(failure);
    await expect(second).rejects.toBe(failure);
    expect(gate.runs).toBe(1);
    await early.close();
  });

  it("starts nothing queued once closed, and settles only after the loads in flight", async () => {
    const { early, register } = setup();
    const gates = Array.from({ length: 6 }, () => gatedLoad());
    gates.forEach((gate, index) => {
      early.want(`Acme.Kind${index}`, FP);
      register(`Acme.Kind${index}`, gate.load);
    });
    await settle();

    let closed = false;
    const closing = early.close().then(() => {
      closed = true;
    });
    gates[0]!.release();
    gates[1]!.fail(new Error("unreachable layer"));
    gates[2]!.release();
    await settle();
    expect(closed).toBe(false);

    gates[3]!.release();
    await closing;
    expect(gates.map((gate) => gate.runs)).toEqual([1, 1, 1, 1, 0, 0]);
  });
});
