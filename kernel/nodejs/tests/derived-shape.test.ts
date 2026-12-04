import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A declaration of a `Telo.Type` kind whose schema root synthesizes is a named
 * shape: registered under its canonical id, read at a slot naming it, and
 * binding a contract that names it.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(here, "__fixtures__/derived-shape");

const DERIVED = {
  type: "object",
  properties: { at: { $ref: "telo:DerivedShapeApp/Unit" }, n: { type: "integer" } },
  additionalProperties: false,
};

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

async function boot(): Promise<{ kernel: Kernel; root: any }> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-derived-shape-")));
  dirs.push(dir);
  await fs.cp(FIXTURE, dir, { recursive: true });
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  await kernel.load(path.join(dir, "telo.yaml"));
  await kernel.boot();
  return { kernel, root: (kernel as unknown as { rootContext: any }).rootContext };
}

describe("a derived named shape", () => {
  it("is answered by its canonical id and at a slot naming it, by reference and inline", async () => {
    const { kernel, root } = await boot();
    const byReference = root.resourceInstances.get("byReference").instance;
    expect(byReference.looked).toEqual(DERIVED);
    expect(byReference.atModel).toEqual(DERIVED);
    expect(root.resourceInstances.get("inline").instance.atModel).toEqual(DERIVED);
    await kernel.teardown();
  });

  it("is answered at a slot of a provider a template body declares inline, declared inline there", async () => {
    const { kernel, root } = await boot();
    await expect(root.resourceInstances.get("shelf").instance.invoke({})).resolves.toEqual({
      type: "object",
      properties: { label: { type: "string" }, day: { type: "string" } },
      required: ["day"],
    });
    await kernel.teardown();
  });

  it("binds a contract naming it", async () => {
    const { kernel, root } = await boot();
    const typed = root.resourceInstances.get("typed").instance;
    await expect(typed.invoke({ n: 3 })).resolves.toBe(3n);
    await expect(typed.invoke({ n: 3, time: "noon" })).rejects.toMatchObject({ code: "ERR_INPUT_INVALID" });
    await kernel.teardown();
  });
});
