import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import {
  BOOLEAN_LOGIC,
  buildDependencyGraph,
  dependencyLoops,
  findCycle,
  firstLoops,
  formatCycle,
  ONE_READING,
} from "../src/dependency-graph.js";
import { AliasResolver } from "../src/alias-resolver.js";
import { DefinitionRegistry } from "../src/definition-registry.js";

const ref = (name: string) => makeTaggedSentinel("ref", name);

const echoDef = {
  kind: "Telo.Definition",
  metadata: { name: "Echo", module: "test" },
  extends: "Telo.Operation",
  schema: { type: "object", properties: {} },
};

const holderDef = {
  kind: "Telo.Definition",
  metadata: { name: "Holder", module: "test" },
  extends: "Telo.Operation",
  schema: {
    type: "object",
    properties: {
      dep: { "x-telo-ref": { kind: "test.Echo", use: "dependency" } },
      shape: { "x-telo-ref": { kind: "Telo.Type", use: "schema" } },
    },
  },
};

const typeDef = {
  kind: "Telo.Definition",
  metadata: { name: "Shape", module: "test" },
  extends: "Telo.Type",
  schema: { type: "object", properties: {} },
};

/** Mirrors the builtin `Telo.Application.targets`: a step-context array whose
 *  items are INLINE in the schema, so the field map reaches them and Phase 5
 *  injects there. */
const appDef = {
  kind: "Telo.Definition",
  metadata: { name: "App", module: "test" },
  extends: "Telo.Template",
  schema: {
    type: "object",
    properties: {
      targets: {
        "x-telo-step-context": { invoke: "invoke", outputType: "outputType" },
        type: "array",
        items: {
          "x-telo-ref": { kind: "telo.Runnable", use: "call" },
          anyOf: [
            { type: "string" },
            {
              type: "object",
              required: ["ref"],
              properties: {
                ref: { "x-telo-ref": { kind: "telo.Runnable", use: "call" }, type: "object" },
                when: { type: "string" },
              },
            },
            {
              type: "object",
              required: ["invoke"],
              properties: {
                name: { type: "string" },
                invoke: {
                  "x-telo-ref": { kind: "telo.Executable", use: "call", inputs: "/inputs" },
                  type: "object",
                },
                inputs: { type: "object" },
              },
            },
          ],
        },
      },
    },
  },
};

function registryOf(...defs: unknown[]): DefinitionRegistry {
  const registry = new DefinitionRegistry();
  for (const def of defs) registry.register(def as never);
  return registry;
}

describe("buildDependencyGraph — parity with the pre-graph walker", () => {
  it("orders a dependency edge and ignores a schema edge", () => {
    const resources = [
      {
        kind: "test.Holder",
        metadata: { name: "H" },
        dep: ref("E"),
        shape: ref("S"),
      },
      { kind: "test.Echo", metadata: { name: "E" } },
      { kind: "test.Shape", metadata: { name: "S" } },
    ] as unknown as ResourceManifest[];
    const { order, cycle } = buildDependencyGraph(resources, registryOf(holderDef, echoDef, typeDef));
    expect(cycle).toBeUndefined();
    const names = order!.map((n) => n.name);
    // The dependency target precedes its holder; the Type target is unordered.
    expect(names.indexOf("E")).toBeLessThan(names.indexOf("H"));
    expect(names).toContain("S");
  });

  it("reports a cycle with its path", () => {
    const cyclicDef = {
      kind: "Telo.Definition",
      metadata: { name: "Loop", module: "test" },
      extends: "Telo.Operation",
      schema: {
        type: "object",
        properties: { dep: { "x-telo-ref": { kind: "test.Loop", use: "dependency" } } },
      },
    };
    const resources = [
      { kind: "test.Loop", metadata: { name: "A" }, dep: ref("B") },
      { kind: "test.Loop", metadata: { name: "B" }, dep: ref("A") },
    ] as unknown as ResourceManifest[];
    const { order, cycle } = buildDependencyGraph(resources, registryOf(cyclicDef));
    expect(order).toBeUndefined();
    expect(cycle!.length).toBeGreaterThanOrEqual(3);
    expect(formatCycle(cycle!)).toContain("Circular dependency detected");
  });

  it("reports each disjoint loop once, the kernel's cycle among them", () => {
    const loopDef = {
      kind: "Telo.Definition",
      metadata: { name: "Loop", module: "test" },
      extends: "Telo.Operation",
      schema: {
        type: "object",
        properties: { dep: { "x-telo-ref": { kind: "test.Loop", use: "dependency" } } },
      },
    };
    const resources = [
      { kind: "test.Loop", metadata: { name: "Head" }, dep: ref("A") },
      { kind: "test.Loop", metadata: { name: "A" }, dep: ref("B") },
      { kind: "test.Loop", metadata: { name: "B" }, dep: ref("A") },
      { kind: "test.Loop", metadata: { name: "C" }, dep: ref("D") },
      { kind: "test.Loop", metadata: { name: "D" }, dep: ref("E") },
      { kind: "test.Loop", metadata: { name: "E" }, dep: ref("C") },
      { kind: "test.Loop", metadata: { name: "Self" }, dep: ref("Self") },
    ] as unknown as ResourceManifest[];
    const { cycle, cycles } = buildDependencyGraph(resources, registryOf(loopDef));
    expect(cycles!.map((c) => c.map((n) => n.name))).toEqual([
      ["A", "B", "A"],
      ["C", "D", "E", "C"],
      ["Self", "Self"],
    ]);
    expect(cycles![0]).toEqual(cycle);
  });

  it("keeps a scope-declared target out of boot order", () => {
    const scopedDef = {
      kind: "Telo.Definition",
      metadata: { name: "Scoped", module: "test" },
      extends: "Telo.Task",
      schema: {
        type: "object",
        properties: {
          with: { "x-telo-scope": ["/targets"], type: "array", items: { type: "object" } },
          targets: {
            type: "array",
            items: { "x-telo-ref": { kind: "telo.Runnable", use: "call" } },
          },
        },
      },
    };
    const resources = [
      {
        kind: "test.Scoped",
        metadata: { name: "Outer" },
        with: [{ kind: "test.Echo", metadata: { name: "inner" } }],
        targets: [ref("inner")],
      },
    ] as unknown as ResourceManifest[];
    const { order } = buildDependencyGraph(resources, registryOf(scopedDef, echoDef));
    expect(order!.map((n) => n.name)).toEqual(["Outer"]);
  });
});

describe("buildDependencyGraph — boot targets stay ordered (regression)", () => {
  // The exclusion of step edges from init order must key on "is this site a
  // Phase-5 injection site", never on node kind: `Telo.Application.targets` is
  // a step array whose inline items the field map reaches and the kernel
  // injects into. A revision that dropped these edges let an Application
  // initialize before its inline-invoke target existed.
  const resources = [
    {
      kind: "test.App",
      metadata: { name: "Main" },
      targets: [
        ref("Plain"),
        { ref: ref("Gated"), when: "${{ variables.go }}" },
        { name: "boot", invoke: ref("Inline"), inputs: {} },
      ],
    },
    { kind: "test.Echo", metadata: { name: "Plain" } },
    { kind: "test.Echo", metadata: { name: "Gated" } },
    { kind: "test.Echo", metadata: { name: "Inline" } },
  ] as unknown as ResourceManifest[];

  it("orders every target form before the application", () => {
    const { order, cycle } = buildDependencyGraph(resources, registryOf(appDef, echoDef));
    expect(cycle).toBeUndefined();
    const names = order!.map((n) => n.name);
    for (const target of ["Plain", "Gated", "Inline"]) {
      expect(names.indexOf(target), `${target} must precede Main`).toBeLessThan(
        names.indexOf("Main"),
      );
    }
  });
});

describe("buildDependencyGraph — module calls", () => {
  const cel = (source: string) => makeTaggedSentinel("cel", source);

  it("orders a callee before the resource whose expression calls it", () => {
    const resources = [
      { kind: "test.Echo", metadata: { name: "caller" }, value: cel("Self.callee(1)") },
      { kind: "test.Echo", metadata: { name: "callee" } },
    ] as unknown as ResourceManifest[];
    const names = buildDependencyGraph(resources, registryOf(echoDef)).order!.map((n) => n.name);
    expect(names).toEqual(["callee", "caller"]);
  });

  it("reports a body calling itself as a cycle", () => {
    const resources = [
      { kind: "test.Echo", metadata: { name: "loop" }, value: cel("Self.loop(1)") },
    ] as unknown as ResourceManifest[];
    const { order, cycle } = buildDependencyGraph(resources, registryOf(echoDef));
    expect(order).toBeUndefined();
    expect(cycle!.map((n) => n.name)).toEqual(["loop", "loop"]);
  });
});

describe("buildDependencyGraph — startup reads of observed state", () => {
  const cel = (source: string) => makeTaggedSentinel("cel", source);
  const endpointDef = {
    kind: "Telo.Definition",
    metadata: { name: "Endpoint", module: "test" },
    extends: "Telo.Provider",
    schema: {
      type: "object",
      properties: {
        host: { type: "string", "x-telo-eval": "compile" },
        later: { type: "string", "x-telo-eval": "runtime" },
      },
    },
    status: { type: "object", properties: { host: { type: "string" } } },
  };

  it("initializes a producer before a resource reading its status at startup", () => {
    const resources = [
      { kind: "test.Endpoint", metadata: { name: "reader" }, host: cel("resources.db.status.host") },
      { kind: "test.Endpoint", metadata: { name: "db" } },
    ] as unknown as ResourceManifest[];
    const names = buildDependencyGraph(resources, registryOf(endpointDef)).order!.map((n) => n.name);
    expect(names).toEqual(["db", "reader"]);
  });

  it("orders nothing for a read that resolves while the application runs", () => {
    const resources = [
      { kind: "test.Endpoint", metadata: { name: "reader" }, later: cel("resources.db.status.host") },
      { kind: "test.Endpoint", metadata: { name: "db" }, later: cel("resources.reader.status.host") },
    ] as unknown as ResourceManifest[];
    const { order, cycle } = buildDependencyGraph(resources, registryOf(endpointDef));
    expect(cycle).toBeUndefined();
    expect(order!.map((n) => n.name)).toEqual(["reader", "db"]);
  });

  it("reports producers reading each other at startup as a cycle", () => {
    const resources = [
      { kind: "test.Endpoint", metadata: { name: "a" }, host: cel("resources.b.status.host") },
      { kind: "test.Endpoint", metadata: { name: "b" }, host: cel("resources.a.status.host") },
    ] as unknown as ResourceManifest[];
    const { order, cycle } = buildDependencyGraph(resources, registryOf(endpointDef));
    expect(order).toBeUndefined();
    expect(cycle!.map((n) => n.name)).toEqual(["a", "b", "a"]);
  });

  it("creates the import before a resource reading an exported instance's status at startup", () => {
    const aliases = new AliasResolver();
    aliases.registerUngatedAlias("Self", "App");
    aliases.registerImport("Pg", "Postgres");
    const resources = [
      {
        kind: "test.Endpoint",
        metadata: { name: "reader" },
        host: cel("resources.Pg.endpoint.status.host"),
      },
      { kind: "Telo.Import", metadata: { name: "Pg" }, source: "./pg" },
    ] as unknown as ResourceManifest[];
    const names = buildDependencyGraph(resources, registryOf(endpointDef), aliases).order!.map(
      (n) => n.name,
    );
    expect(names).toEqual(["Pg", "reader"]);
  });
});

describe("buildDependencyGraph — creation order", () => {
  /** The entry's alias table, as analysis registers it for `App`. */
  const appAliases = () => {
    const aliases = new AliasResolver();
    aliases.registerUngatedAlias("Self", "App");
    aliases.registerUngatedAlias("App", "App");
    aliases.registerImport("Lib", "Library");
    return aliases;
  };
  const names = (resources: unknown[]) =>
    buildDependencyGraph(resources as ResourceManifest[], registryOf(), appAliases()).order!.map(
      (n) => n.name,
    );

  it("creates an import and a local definition before what is spelled through them", () => {
    // Written in the worst order: every user before the declaration it needs.
    const app = { module: "App" };
    const order = names([
      { kind: "Telo.Application", metadata: { name: "App" } },
      { kind: "Lib.Echo", metadata: { name: "echo", ...app } },
      { kind: "Self.Page", metadata: { name: "home", ...app } },
      { kind: "App.Page", metadata: { name: "about", ...app } },
      { kind: "Telo.Definition", metadata: { name: "Page", ...app }, extends: "Lib.Base" },
      { kind: "Telo.Import", metadata: { name: "Lib", ...app }, source: "./lib" },
    ]);
    expect(order.indexOf("Lib")).toBeLessThan(order.indexOf("echo"));
    expect(order.indexOf("Lib")).toBeLessThan(order.indexOf("Page"));
    expect(order.indexOf("Page")).toBeLessThan(order.indexOf("home"));
    expect(order.indexOf("Page")).toBeLessThan(order.indexOf("about"));
  });

  it("lets a dependency win over a kind's declaration instead of reporting a cycle", () => {
    // The import is handed an instance of a kind it exports itself: the instance
    // must exist before the import, and it is spelled through the import's alias.
    const { order, cycle } = buildDependencyGraph(
      [
        {
          kind: "Telo.Import",
          metadata: { name: "Lib" },
          source: "./lib",
          resources: { connection: { __ref: true, kind: "Lib.Connection", name: "db" } },
        },
        { kind: "Lib.Connection", metadata: { name: "db" } },
      ] as unknown as ResourceManifest[],
      registryOf(),
      appAliases(),
    );
    expect(cycle).toBeUndefined();
    expect(order!.map((n) => n.name)).toEqual(["db", "Lib"]);
  });

  it("creates an import before a resource whose reference is written through its alias", () => {
    // The import takes a resource input, so it is created after `db`; a caller
    // with no dependency of its own would otherwise be created ahead of it, and
    // its call's literals read before the target's declaration exists.
    const app = { module: "App" };
    const lib = {
      kind: "Telo.Import",
      metadata: { name: "Lib", ...app },
      source: "./lib",
      resources: { connection: { __ref: true, kind: "test.Db", name: "db" } },
    };
    const db = { kind: "test.Db", metadata: { name: "db", ...app } };
    const resolved = names([
      {
        kind: "test.Caller",
        metadata: { name: "resolved", ...app },
        steps: [{ name: "sweep", invoke: { __ref: true, kind: "Lib.Sweep", name: "sweep", alias: "Lib" } }],
      },
      lib,
      db,
    ]);
    expect(resolved).toEqual(["db", "Lib", "resolved"]);

    const tagged = names([
      {
        kind: "test.Caller",
        metadata: { name: "tagged", ...app },
        steps: [{ name: "sweep", invoke: { __tagged: true, engine: "ref", source: "Lib.sweep" } }],
      },
      lib,
      db,
    ]);
    expect(tagged).toEqual(["db", "Lib", "tagged"]);
  });

  it("does not order a resource after an import it only reaches through Self", () => {
    const app = { module: "App" };
    const order = names([
      {
        kind: "test.Caller",
        metadata: { name: "caller", ...app },
        steps: [{ name: "own", invoke: { __ref: true, kind: "App.Thing", name: "thing", alias: "Self" } }],
      },
      { kind: "Telo.Import", metadata: { name: "Lib", ...app }, source: "./lib" },
    ]);
    expect(order).toEqual(["caller", "Lib"]);
  });
});

describe("buildDependencyGraph — a reference through an import alias", () => {
  const aliases = () => {
    const table = new AliasResolver();
    table.registerUngatedAlias("Self", "App");
    table.registerImport("Lib", "Library");
    return table;
  };
  /** An import handed `H`, and `H` reaching the import's export through `at`. */
  const handedTo = (at: "slot" | "step") =>
    buildDependencyGraph(
      [
        {
          kind: "test.Holder",
          metadata: { name: "H" },
          ...(at === "slot"
            ? { dep: ref("Lib.member") }
            : { steps: [{ name: "sweep", invoke: ref("Lib.sweep") }] }),
        },
        {
          kind: "Telo.Import",
          metadata: { name: "Lib" },
          source: "./lib",
          resources: { holder: { __ref: true, kind: "test.Holder", name: "H" } },
        },
      ] as unknown as ResourceManifest[],
      registryOf(holderDef, echoDef),
      aliases(),
    );

  it("is a cycle at a reference slot of a resource handed to that import", () => {
    const { cycle } = handedTo("slot");
    expect(cycle!.map((n) => `${n.kind}/${n.name}`)).toEqual(["test.Holder/H", "Telo.Import/Lib", "test.Holder/H"]);
    expect(formatCycle(cycle!)).toContain("Import 'Lib' initializes after the resources it is handed");
  });

  it("is no cycle at a step, which is dispatched after boot", () => {
    const { cycle, order } = handedTo("step");
    expect(cycle).toBeUndefined();
    expect(order!.map((n) => n.name)).toEqual(["H", "Lib"]);
  });

  it("never reaches a same-named resource of the referring module", () => {
    // `member: !ref Lib.member` as normalization resolves it, the export itself
    // absent from the set as it is at run time.
    const { cycle, order } = buildDependencyGraph(
      [
        {
          kind: "test.Holder",
          metadata: { name: "member" },
          dep: { __ref: true, kind: "Lib.Echo", name: "member", alias: "Lib" },
        },
        { kind: "Telo.Import", metadata: { name: "Lib" }, source: "./lib" },
      ] as unknown as ResourceManifest[],
      registryOf(holderDef, echoDef),
      aliases(),
    );
    expect(cycle).toBeUndefined();
    expect(order!.map((n) => n.name)).toEqual(["Lib", "member"]);
  });
});

describe("a long loop", () => {
  const ids = (nodes: number) => Array.from({ length: nodes }, (_, i) => `n${i}`);

  /** `nodes` nodes each depending on the next, the last on the one halfway; `read` is told of each
   *  arc read. */
  function graph(nodes: number, read: () => void = () => {}) {
    const keys = ids(nodes);
    const arcs = new Map(
      keys.map((id, i) => {
        const to = keys[i + 1] ?? keys[Math.floor(nodes / 2)]!;
        return [id, [Object.defineProperty({ held: true }, "to", { get: () => (read(), to) }) as { to: string; held: boolean }]];
      }),
    );
    return { nodes: keys, present: () => true, arcs: (id: string) => arcs.get(id)! };
  }

  /** The loop such a graph holds: its second half, closed. */
  const loopOf = (nodes: number) => [...ids(nodes).slice(Math.floor(nodes / 2)), `n${Math.floor(nodes / 2)}`];

  it("is found whole by both searches", () => {
    const nodes = 10_000;
    const loop = loopOf(nodes).join();
    const loops = firstLoops(BOOLEAN_LOGIC, graph(nodes));
    expect(loops.map((found) => found.keys.join() === loop)).toEqual([true]);
    const deps = new Map(ids(nodes).map((id, i) => [id, new Set([`n${i + 1 < nodes ? i + 1 : nodes / 2}`])]));
    expect(findCycle(ids(nodes), deps).join() === loop).toBe(true);
    const component = new Set(loopOf(nodes));
    expect(findCycle(component, deps, component).join() === loop).toBe(true);
  });

  it("is reported from its boot order, one loop beside another", () => {
    const nodes = 10_000;
    const linkDef = {
      kind: "Telo.Definition",
      metadata: { name: "Link", module: "test" },
      extends: "Telo.Operation",
      schema: { type: "object", properties: { dep: { "x-telo-ref": { kind: "test.Link", use: "dependency" } } } },
    };
    const ring = (prefix: string) =>
      Array.from({ length: nodes / 2 }, (_, i) => ({
        kind: "test.Link",
        metadata: { name: `${prefix}${i}` },
        dep: ref(`${prefix}${(i + 1) % (nodes / 2)}`),
      }));
    const { cycles } = buildDependencyGraph([...ring("a"), ...ring("b")] as unknown as ResourceManifest[], registryOf(linkDef));
    expect(cycles!.map((cycle) => [cycle.length, cycle[0]!.name, cycle[cycle.length - 1]!.name])).toEqual([
      [nodes / 2 + 1, "a0", "a0"],
      [nodes / 2 + 1, "b0", "b0"],
    ]);
  });

  it("is searched for by reading each arc a bounded number of times", () => {
    let before: number | undefined;
    for (const nodes of [250, 500, 1_000]) {
      let read = 0;
      expect(dependencyLoops(BOOLEAN_LOGIC, graph(nodes, () => read++), ONE_READING)).toHaveLength(1);
      if (before !== undefined) expect(read).toBeLessThanOrEqual(2.5 * before);
      before = read;
    }
  });
});
