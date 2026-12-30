import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A misdirected `outputTo` is refused when its kind or named shape registers:
 * documents created in a scope of a booted application, which no load-time
 * analysis stands in front of.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
});

async function createInScope(manifest: Record<string, unknown>): Promise<{ code?: string; message: string } | undefined> {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  kernels.push(kernel);
  await kernel.load(path.resolve(here, "__fixtures__/output-to-guard/telo.yaml"));
  await kernel.boot();
  const scope = (
    kernel as unknown as {
      rootContext: { createScopeHandle(manifests: unknown[], holder: unknown): { run(fn: () => Promise<void>): Promise<void> } };
    }
  ).rootContext.createScopeHandle([{ ...manifest, metadata: { ...(manifest.metadata as object), module: "OutputToGuard" } }], {
    kind: "Telo.Sequence",
    metadata: { name: "holder", module: "OutputToGuard" },
  });
  try {
    await scope.run(async () => {});
    return undefined;
  } catch (error) {
    return rootCause(error);
  }
}

const schema = (slot: string) => ({
  type: "object",
  properties: {
    source: { "x-telo-ref": { kind: "Telo.Operation", use: "call", outputTo: { slot, member: "body" } } },
    target: { "x-telo-ref": { kind: "Telo.Executable", use: "call" } },
    note: { type: "string" },
  },
});

describe("the kernel's outputTo refusal", () => {
  it.each([
    ["Telo.Definition", { extends: "Telo.Type" }],
    ["Telo.JsonSchema", {}],
  ])("refuses a %s whose outputTo names no reference slot", async (kind, extra) => {
    expect(await createInScope({ kind, metadata: { name: "Relay" }, ...extra, schema: schema("/note") })).toEqual({
      code: "ERR_X_TELO_REF_INVALID_OUTPUT_TO",
      message: expect.stringContaining(
        `${kind} 'Relay': x-telo-ref at 'schema.properties.source' declares 'outputTo: { slot: /note, member: body }', ` +
          "but '/note' is not a reference slot, so nothing takes the output. (at 'schema.properties.source.x-telo-ref.outputTo')",
      ),
    });
  }, 60_000);

  it("refuses a kind whose outputTo names the value handed over by no JSON Pointer", async () => {
    const relay = schema("/target");
    relay.properties.source["x-telo-ref"].outputTo = { slot: "/target", member: "body", from: "items" } as never;
    expect(await createInScope({ kind: "Telo.Definition", metadata: { name: "Relay" }, extends: "Telo.Type", schema: relay })).toEqual({
      code: "ERR_X_TELO_REF_INVALID_OUTPUT_TO",
      message: expect.stringContaining(`its 'from' "items" is no JSON Pointer into the source's output`),
    });
  }, 60_000);

  it("refuses a kind whose alsoReadBy names a field reading nothing of the output", async () => {
    const relay = schema("/target");
    relay.properties.source["x-telo-ref"].outputTo = { slot: "/target", member: "body", alsoReadBy: "/note" } as never;
    expect(await createInScope({ kind: "Telo.Definition", metadata: { name: "Relay" }, extends: "Telo.Type", schema: relay })).toEqual({
      code: "ERR_X_TELO_REF_INVALID_OUTPUT_TO",
      message: expect.stringContaining("its 'alsoReadBy' '/note' reads nothing of the output"),
    });
  }, 60_000);

  it("registers a kind whose outputTo names a sibling reference slot", async () => {
    expect(await createInScope({ kind: "Telo.Definition", metadata: { name: "Relay" }, extends: "Telo.Type", schema: schema("/target") })).toBeUndefined();
  }, 60_000);
});

type Failure = { code?: string; message: string; diagnostics?: Failure[]; children?: Failure[]; derived?: boolean };

function rootCause(error: unknown): { code?: string; message: string } {
  const failure = error as Failure;
  const nested = [...(failure.diagnostics ?? []), ...(failure.children ?? [])].filter((d) => !d.derived);
  return nested.length > 0 ? rootCause(nested[0]) : { code: failure.code, message: failure.message };
}
