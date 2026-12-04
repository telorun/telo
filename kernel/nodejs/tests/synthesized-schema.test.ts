import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * `x-telo-synthesized-schema` and `x-telo-property-name-of` at run time: a
 * contract bound to the schema a value synthesizes, a property name refused at
 * creation, and a malformed annotation refused where its kind or shape
 * registers.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(here, "__fixtures__/synthesized-schema");

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

async function boot(entry: string): Promise<{ kernel: Kernel; root: any }> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-synthesized-")));
  dirs.push(dir);
  await fs.cp(FIXTURE, dir, { recursive: true });
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  await kernel.load(path.join(dir, entry, "telo.yaml"));
  await kernel.boot();
  return { kernel, root: (kernel as unknown as { rootContext: any }).rootContext };
}

describe("a contract node held to a synthesized schema", () => {
  it("binds the schema the declaration's value synthesizes", async () => {
    const { kernel, root } = await boot("app");
    const query = root.resourceInstances.get("byReason").instance;
    await expect(query.invoke({ labels: { reason: "timeout" } })).resolves.toEqual({
      labels: { reason: "timeout" },
      value: 1,
    });
    await expect(query.invoke({ labels: { reason: "timeout", region: "eu" } })).rejects.toMatchObject({
      code: "ERR_OUTPUT_INVALID",
    });
    await kernel.teardown();
  });
});

describe("ctx.resolveSynthesizedSchema", () => {
  it("answers the schema a place in the declaration synthesizes, nothing where none does, and refuses a malformed pointer", async () => {
    const { kernel, root } = await boot("app");
    expect(root.resourceInstances.get("byReason").instance.synthesized).toEqual({
      expr: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"], additionalProperties: false },
      root: undefined,
      malformed: "ERR_INVALID_VALUE",
    });
    await kernel.teardown();
  });
});

describe("a property name the schema it is held to does not declare", () => {
  it("refuses a dependency's resource when it is created", async () => {
    await expect(boot("dependency")).rejects.toThrow(
      "Acme.Query/byReasn: field 'expr.group[0]': 'reasn' names no property of the schema it is held to, which declares 'reason' [ERR_PROPERTY_NAME_UNDECLARED]",
    );
  });
});

describe("a malformed annotation", () => {
  it("is refused at load where an import reaches a dependency's named shape", async () => {
    const refusal = await boot("shape-dependency").then(
      () => undefined,
      (error: { code?: string; diagnostics?: { code: string; message: string; origin?: { path?: string } }[] }) => error,
    );
    expect(refusal?.code).toBe("ERR_MANIFEST_VALIDATION_FAILED");
    expect(refusal?.diagnostics?.map((d) => [d.code, d.origin?.path, d.message.includes("it is on a node that is no string")])).toContainEqual([
      "PROPERTY_NAME_OF_INVALID",
      "imports.BadShape",
      true,
    ]);
  });

  it("refuses a stringify with a key beside its operand where its kind registers", () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    expect(() =>
      kernel.registerResourceDefinition({
        kind: "Telo.Definition",
        metadata: { name: "Query", module: "Acme" },
        capability: "Telo.Provider",
        schema: {
          type: "object",
          properties: { of: { type: "object", "x-telo-synthesized-schema": { stringify: { from: "0/of" }, names: "a" } } },
        },
      } as any),
    ).toThrow(
      expect.objectContaining({
        code: "ERR_SYNTHESIZED_SCHEMA_INVALID",
        message: expect.stringContaining("'names', which is not a key of 'stringify'"),
      }),
    );
  });

  it("is refused where its kind registers", () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    expect(() =>
      kernel.registerResourceDefinition({
        kind: "Telo.Definition",
        metadata: { name: "Query", module: "Acme" },
        capability: "Telo.Provider",
        schema: {
          type: "object",
          properties: { of: { type: "object", "x-telo-synthesized-schema": { pick: { from: "1/of" } } } },
        },
      } as any),
    ).toThrow(
      expect.objectContaining({
        code: "ERR_SYNTHESIZED_SCHEMA_INVALID",
        message: expect.stringContaining("Telo.Definition 'Query' declares 'schema.properties.of.x-telo-synthesized-schema'"),
      }),
    );
  });
});
