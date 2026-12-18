import { moduleSourceDigest } from "@telorun/analyzer";
import { failureFramesOf } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";
import { RESOURCE_CREATE_COMPLETED } from "../src/resource-timing.js";

/** A library named `Shared` whose `Client` takes `output` of `type`. */
const shared = (type: string) => `kind: Telo.Library
metadata: { name: Shared, version: 1.0.0 }
exports: { kinds: [Client], resources: [client] }
---
kind: Telo.Definition
metadata: { name: Client }
capability: Telo.Invocable
schema: { type: object }
inputType: { type: object, properties: { output: { type: ${type} } }, required: [output] }
resources:
  - kind: Telo.Value
    metadata: { name: answer }
    value: done
invoke: !ref answer
---
kind: Self.Client
metadata: { name: client }
`;

describe("two imported libraries sharing a name", () => {
  it("refuse a call through the second's own contract, naming the module by its name", async () => {
    const memory = new MemorySource();
    memory.set("a", shared("integer"));
    memory.set("b", shared("string"));
    memory.set(
      "app",
      `kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
imports: { A: memory://a, B: memory://b }
targets:
  - invoke: !ref A.client
    inputs: { output: 7 }
  - invoke: !ref B.client
    inputs: { output: !cel "dyn(7)" }
`,
    );
    const kernel = new Kernel({ sources: [memory], env: {} });
    await kernel.load("memory://app");

    const error = await kernel.start().then(
      () => undefined,
      (err: unknown) => err,
    );

    expect((error as { code?: string }).code).toBe("ERR_INPUT_INVALID");
    expect((error as Error).message).toBe(
      `Self.Client (Shared.Client)/client: inputs do not satisfy the declared inputType: ` +
        `Invalid value passed: {"output":7}. Error: /output must be string`,
    );
    expect(failureFramesOf(error).map((frame) => `${frame.kind} ${frame.name}`)).toEqual([
      "Shared.Client client",
      "Telo.Application App",
    ]);
    // B, the later claimant, holds an identity of its own beside A's bare name.
    const identity = `Shared-${await moduleSourceDigest("memory://b/telo.yaml")}`;
    expect(kernel.getAnalysisRegistry().moduleNameOf(identity)).toBe("Shared");
    await kernel.teardown();
  });

  it("name each module by its name in creation events and resource timings", async () => {
    const memory = new MemorySource();
    memory.set("a", shared("integer"));
    memory.set("b", shared("string"));
    memory.set(
      "app",
      `kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
imports: { A: memory://a, B: memory://b }
targets:
  - invoke: !ref A.client
    inputs: { output: 7 }
  - invoke: !ref B.client
    inputs: { output: seven }
`,
    );
    const kernel = new Kernel({ sources: [memory], env: {} });
    type Payload = { resource: { name: string; module?: string } };
    const created: Payload["resource"][] = [];
    const timed: Payload["resource"][] = [];
    kernel.on("*", (event) => {
      if (String(event.name).endsWith(".Created")) created.push((event.payload as Payload).resource);
    });
    kernel.on(RESOURCE_CREATE_COMPLETED, (event) => timed.push((event.payload as Payload).resource));
    await kernel.load("memory://app");
    await kernel.start();

    for (const resources of [created, timed]) {
      expect(resources.filter((r) => r.name === "client").map((r) => r.module)).toEqual(["Shared", "Shared"]);
      expect(new Set(resources.flatMap((r) => (r.module === undefined ? [] : [r.module])))).toEqual(new Set(["App", "Shared"]));
    }
    await kernel.teardown();
  });

  it("expand the second's own choices before its resources are created", async () => {
    const memory = new MemorySource();
    memory.set("a", "kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\n");
    memory.set(
      "b",
      `kind: Telo.Library
metadata: { name: Shared, version: 1.0.0 }
variables:
  flag: { type: boolean, default: false }
exports: { resources: [picked] }
--- !if
metadata: { name: picked }
if: !cel "variables.flag"
then: { kind: Telo.Value, value: 1 }
else: { kind: Telo.Value, value: 2 }
`,
    );
    memory.set(
      "app",
      `kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
imports: { A: memory://a, B: memory://b }
targets:
  - invoke: !ref B.picked
`,
    );
    const kernel = new Kernel({ sources: [memory], env: {} });
    await kernel.load("memory://app");
    // The chosen declaration exists, so the boot target dispatches it.
    await expect(kernel.start()).resolves.toBeUndefined();
    await kernel.teardown();
  });
});
