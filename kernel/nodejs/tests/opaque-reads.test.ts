import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { ModuleContext } from "../src/module-context.js";
import { whileBuilding } from "../src/runtime-reads.js";

/**
 * A context whose resources exist as soon as they are registered, so a test can
 * drive `getInstance` without running the init loop.
 */
function moduleContext(): ModuleContext {
  return new ModuleContext(
    "test",
    {},
    {},
    {},
    [],
    async (_ctx, resource) => ({
      resource,
      instance: { snapshot: () => ({}) },
      ctx: {},
    }),
    async () => {},
  );
}

const manifest = (name: string): ResourceManifest =>
  ({ kind: "Test.Thing", metadata: { name } }) as unknown as ResourceManifest;

async function withResources(...names: string[]): Promise<ModuleContext> {
  const ctx = moduleContext();
  for (const name of names) ctx.registerManifest(manifest(name));
  await ctx.initializeResources();
  return ctx;
}

describe("a name resolved through the module context", () => {
  /** What `read` told of the names resolved while `holder` was built, or not. */
  async function told(read: (ctx: ModuleContext) => unknown, building: boolean, ctx?: ModuleContext) {
    const context = ctx ?? (await withResources("store"));
    const names: [string, string][] = [];
    context.byNameRead = (reader, _context, name) => names.push([reader.name, name]);
    await (building ? whileBuilding(context, "holder", async () => read(context)) : read(context));
    return names;
  }

  it("binds the resource being created or initialized to its target", async () => {
    expect(await told((ctx) => ctx.getInstance("store"), true)).toEqual([["holder", "store"]]);
  });

  it("binds nothing in a dispatch, which resolves it again next time", async () => {
    expect(await told((ctx) => ctx.getInstance("store"), false)).toEqual([]);
  });

  it("binds nothing where it came out of a declared reference, whose edge is in the manifest", async () => {
    expect(await told((ctx) => ctx.getInstance("store", { kind: "Test.Thing", name: "store" }), true)).toEqual([]);
  });

  it("binds a target whose resolution deferred, since the resource will retry", async () => {
    const pending = moduleContext();
    pending.registerManifest(manifest("store"));
    const read = (ctx: ModuleContext) =>
      expect(() => ctx.getInstance("store")).toThrowError(/not initialized yet/);
    expect(await told(read, true, pending)).toEqual([["holder", "store"]]);
  });
});
