import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";

/**
 * A refused `passes` is refused when its kind registers: kind documents
 * created in a scope of a booted application, which no load-time analysis
 * stands in front of.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
});

async function createInScope(manifest: Record<string, unknown>): Promise<{ code?: string; message: string } | undefined> {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  kernels.push(kernel);
  await kernel.load(path.resolve(here, "__fixtures__/passes-guard/telo.yaml"));
  await kernel.boot();
  const scope = (
    kernel as unknown as {
      rootContext: { createScopeHandle(manifests: unknown[], holder: unknown): { run(fn: () => Promise<void>): Promise<void> } };
    }
  ).rootContext.createScopeHandle([{ ...manifest, metadata: { ...(manifest.metadata as object), module: "PassesGuard" } }], {
    kind: "Telo.Sequence",
    metadata: { name: "holder", module: "PassesGuard" },
  });
  try {
    await scope.run(async () => {});
    return undefined;
  } catch (error) {
    return rootCause(error);
  }
}

const knob = (passes: Record<string, unknown>) => ({ "x-telo-ref": { kind: "PassesGuard.Knob", use: "call", passes } });

const dial = (passes: Record<string, unknown>) => ({
  kind: "Telo.Definition",
  metadata: { name: "Dial" },
  extends: "Telo.Type",
  schema: {
    type: "object",
    properties: {
      shape: { "x-telo-ref": { kind: "Telo.Type", use: "schema" } },
      knobs: { type: "array", items: { anyOf: [{ type: "string" }, knob(passes)] } },
    },
  },
});

const panel = (bin: string) => ({
  kind: "Telo.Definition",
  metadata: { name: "Panel" },
  extends: "Telo.Type",
  schema: {
    type: "object",
    properties: {
      shape: { "x-telo-ref": { kind: "Telo.Type", use: "schema" } },
      feed: { "x-telo-ref": { kind: "PassesGuard.Feed", use: "dependency" } },
      rack: { "x-telo-ref": { kind: "PassesGuard.Feed", use: "call", passes: { shape: "1/shape", bin } } },
    },
  },
});

const rack = (pointer: string) => ({
  kind: "Telo.Definition",
  metadata: { name: "Rack" },
  extends: "Telo.Type",
  inputType: {
    type: "object",
    additionalProperties: false,
    properties: {
      bin: {
        type: "object",
        additionalProperties: false,
        properties: { shapes: { type: "object", additionalProperties: false, properties: { edit: { type: "object" } } } },
      },
    },
  },
  schema: { type: "object", properties: { slots: { type: "array", items: { type: "object", properties: { knob: knob({ shape: { inputs: pointer } }) } } } } },
});

const wrapped = (passes: Record<string, unknown>, pointer?: string) => ({
  kind: "Telo.Definition",
  metadata: { name: "Wrapped" },
  extends: "Telo.Type",
  inputType: { kind: "Telo.JsonSchema", schema: { type: "object", additionalProperties: false, properties: { shape: { type: "object" } } } },
  schema: {
    type: "object",
    properties: {
      knob: { "x-telo-ref": { kind: "PassesGuard.WrappedKnob", use: "call", passes: pointer ? { shape: { inputs: pointer } } : passes } },
    },
  },
});

const hub = (pointer: string) => ({
  kind: "Telo.Definition",
  metadata: { name: "Holder" },
  extends: "Telo.Type",
  schema: {
    type: "object",
    properties: {
      hub: { "x-telo-ref": { kind: "PassesGuard.Hub", use: "dependency" } },
      knob: { "x-telo-ref": { kind: "PassesGuard.Knob", use: "call", passes: { shape: pointer } } },
    },
  },
});

describe("the kernel's passes refusal", () => {
  it.each([
    ["an { inputs: } pointer naming a member the inputType lacks", rack("/bin/shapes/edi"), "this kind's 'inputType' declares nothing at '/bin/shapes/edi'"],
    ["a relative pointer reaching no knob", dial({ shape: "2/shpae" }), "'/shpae' names nothing the schema declares"],
    ["a relative pointer climbing above the kind document", dial({ shape: "3/shape" }), "it climbs 3 levels from the slot's value"],
    ["a pointer reaching nothing past a reference slot", panel("1/feed/bi"), "'/feed/bi' names nothing the schema declares"],
    ["an { inputs: } pointer naming a member a wrapped inputType lacks", wrapped({}, "/shpae"), "this kind's 'inputType' declares nothing at '/shpae'"],
    ["a member key a wrapped closed inputType lacks", wrapped({ shpae: "1/knob" }), "'PassesGuard.WrappedKnob' takes a closed input contract declaring no member 'shpae'"],
    ["a member key the slot kind's closed inputType lacks", dial({ shpae: "2/shape" }), "'PassesGuard.Knob' takes a closed input contract declaring no member 'shpae'"],
  ])("refuses %s", async (_, manifest, reason) => {
    expect(await createInScope(manifest)).toEqual({ code: "ERR_X_TELO_REF_INVALID_PASSES", message: expect.stringContaining(reason) });
  }, 60_000);

  it("registers locations reaching declared knobs, past reference slots", async () => {
    expect(await createInScope(panel("1/feed/bin/shapes"))).toBeUndefined();
    expect(await createInScope(rack("/bin/shapes/edit"))).toBeUndefined();
    expect(await createInScope(dial({ shape: "2/shape" }))).toBeUndefined();
    expect(await createInScope(wrapped({}, "/shape"))).toBeUndefined();
    expect(await createInScope(hub("1/hub/extra"))).toBeUndefined();
  }, 60_000);
});

/** `Tick` extends `Event`, so the two hold one `$ref`, naming a different `Payload` in each. */
const extendedContract = (branches: string[]) => `kind: Telo.Application
metadata: { name: App }
---
kind: Telo.JsonSchema
metadata: { name: Event }
schema:
  type: object
  allOf: [{ $ref: "#/$defs/Payload" }]
  $defs: { Payload: { type: object, properties: { record: { type: object } } } }
---
kind: Telo.JsonSchema
metadata: { name: Tick }
extends: Event
schema:
  type: object
  $defs: { Payload: { type: object, properties: { at: { type: string } } } }
---
kind: Telo.Definition
metadata: { name: Knob }
extends: Telo.Operation
inputType:
  type: object
  additionalProperties: false
  anyOf: [${branches.map((name) => `{ $ref: telo://Self/${name} }`).join(", ")}]
schema: { type: object, additionalProperties: false, properties: {} }
resources: [{ kind: Telo.Value, metadata: { name: one }, value: 1 }]
invoke: !ref one
---
kind: Telo.Definition
metadata: { name: Dial }
extends: Telo.Operation
inputType: { type: object, properties: { record: { type: object } } }
schema:
  type: object
  additionalProperties: false
  properties:
    knob: { x-telo-ref: { kind: Self.Knob, use: call, passes: { record: { inputs: /record } } } }
resources: [{ kind: Telo.Value, metadata: { name: one }, value: 1 }]
invoke: !ref one
---
kind: Self.Knob
metadata: { name: knob }
---
kind: Self.Dial
metadata: { name: dial }
knob: !ref knob
`;

describe("a member a slot kind's contract declares through a shape and one extending it", () => {
  it.each([["Tick", "Event"], ["Event", "Tick"]])("boots with %s first", async (...branches) => {
    const source = new MemorySource();
    source.set("app", extendedContract(branches));
    const kernel = new Kernel({ sources: [source], env: {} });
    kernels.push(kernel);
    await kernel.load("memory://app");
    await expect(kernel.boot()).resolves.toBeUndefined();
  }, 60_000);
});

type Failure = { code?: string; message: string; diagnostics?: Failure[]; children?: Failure[]; derived?: boolean };

function rootCause(error: unknown): { code?: string; message: string } {
  const failure = error as Failure;
  const nested = [...(failure.diagnostics ?? []), ...(failure.children ?? [])].filter((d) => !d.derived);
  return nested.length > 0 ? rootCause(nested[0]) : { code: failure.code, message: failure.message };
}
