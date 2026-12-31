import { NOOP_LOGGER, type RuntimeError } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { precompileApplicationEnvSchemas, precompileDefinitionSchemas } from "../src/application-env.js";
import { bindContract, resolveBoundContract } from "../src/invocation-contract-binding.js";
import { Kernel } from "../src/kernel.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";
import { ResourceContextImpl } from "../src/resource-context.js";
import { SchemaValidator } from "../src/schema-validator.js";

/** A validation nesting past the engine's stack judged nothing, so it is refused as the
 *  schema's fault and never as the value's. Each schema here nests without end — a
 *  default its own filling creates again, or a reference back to the same place — so it
 *  passes every engine's stack, whatever its size. */

const RECREATED = "{ type: object, properties: { next: { $ref: '#', default: {} } } }";
const BESIDE_ITSELF = { type: "object", allOf: [{ $ref: "#" }] };
const CLOSED_LINKS = { $ref: "#/$defs/A", $defs: { A: { $ref: "#/$defs/B" }, B: { $ref: "#/$defs/A" } } };

const refusal = (place: string) => ({
  code: "ERR_SCHEMA_NESTING_EXCEEDED",
  message: `${place} cannot be validated — validating it nests past what this engine can follow: nest it less deeply.`,
});

const caught = async (run: () => unknown): Promise<{ code?: string; message?: string }> => {
  try {
    await run();
  } catch (error) {
    const { code, message } = error as RuntimeError;
    return { code, message };
  }
  return {};
};

describe("a validation nesting past the engine", () => {
  it("leaves a dispatch under its own code, naming the target and the side of its contract", async () => {
    const memory = new MemorySource();
    memory.set(
      "app",
      `kind: Telo.Application
metadata: { name: App }
---
kind: Telo.Sequence
metadata: { name: taking }
inputType: { kind: Telo.JsonSchema, schema: ${RECREATED} }
steps: [{ name: one, value: 1 }]
---
kind: Telo.Sequence
metadata: { name: answering }
outputType: { kind: Telo.JsonSchema, schema: ${RECREATED} }
steps: [{ name: one, value: 1 }]
outputs: {}
`,
    );
    const kernel = new Kernel({ sources: [memory], env: {} });
    await kernel.load("memory://app");
    await kernel.boot();
    try {
      expect(await caught(() => kernel.invoke("Telo.Sequence.taking", {}))).toEqual(refusal("Telo.Sequence/taking: its inputs"));
      expect(await caught(() => kernel.invoke("Telo.Sequence.answering", {}))).toEqual(refusal("Telo.Sequence/answering: its result"));
    } finally {
      await kernel.teardown();
    }
  });

  it("is refused under that code by both validators a controller asks for", async () => {
    const ctx = new ResourceContextImpl({} as never, {} as never, { name: "route" });
    const recreated = ctx.createSchemaValidator({ type: "object", properties: { next: { $ref: "#", default: {} } } });
    for (const run of [
      () => recreated.validate({}),
      () => recreated.isValid({}),
      () => ctx.createSchemaValidator(CLOSED_LINKS),
      () => ctx.validateSchema({}, BESIDE_ITSELF),
    ]) {
      expect(await caught(run)).toEqual(refusal("[route]: the value"));
    }
  });

  it("is said by the pass warming the cache, once per schema it could not compile", () => {
    const warned: unknown[] = [];
    const validator = new SchemaValidator();
    validator.setLogger({ ...NOOP_LOGGER, warn: (message, attributes, options) => void warned.push([message, attributes, options]) });
    precompileApplicationEnvSchemas({ kind: "Telo.Application", metadata: { name: "App" }, variables: { size: { env: "SIZE", ...CLOSED_LINKS } } }, validator);
    precompileDefinitionSchemas(
      [{ kind: "Telo.Definition", metadata: { name: "Fetch" }, schema: { ...CLOSED_LINKS }, inputType: { kind: "Telo.JsonSchema", schema: { ...CLOSED_LINKS } } }],
      validator,
    );
    expect(warned).toEqual(
      ["Telo.Application/App: 'variables.size'", "Telo.Definition/Fetch: its inputType", "Telo.Definition/Fetch: its schema"].map((place) => {
        const { code, message } = refusal(place);
        return [message, { "telo.diagnostic.code": code }, undefined];
      }),
    );
  });

  it("is another matter than a value nested past what any validation follows, which stays the value's fault", async () => {
    let deep: object = {};
    for (let level = 1; level <= 100; level++) deep = { next: deep };
    const schema = { type: "object", properties: { next: { $ref: "#" } } };
    const tooDeep = "it is nested deeper than the 100 levels a validation follows: nest it less deeply.";
    const ctx = new ResourceContextImpl({} as never, {} as never, { name: "route" });
    expect((await caught(() => ctx.createSchemaValidator(schema).validate(deep))).message).toBe(`the value cannot be validated — ${tooDeep}`);
    expect(await caught(() => ctx.validateSchema(deep, schema))).toEqual({});

    const instance = { invoke: async (inputs: unknown) => inputs };
    const validator = new SchemaValidator();
    const factory = Object.assign((declared: any) => validator.compile(declared), { schemaOf: () => schema, resolveRef: () => undefined });
    const input = resolveBoundContract("inputType", { inputType: schema } as never, undefined, () => undefined, factory as never);
    bindContract(instance, { input, describeTarget: () => "Acme.Fetch/site" });
    expect(await caught(() => instance.invoke(deep))).toEqual({
      code: "ERR_INPUT_INVALID",
      message: `Acme.Fetch/site: inputs do not satisfy the declared inputType: the value cannot be validated — ${tooDeep}`,
    });
  });
});
