import { describe, expect, it } from "vitest";
import type { ResourceContext } from "@telorun/sdk";
import { create } from "../src/ai-structured-output-controller.js";
import { create as createSubagent } from "../src/ai-subagent-controller.js";

// The static rule judges the schema as written; creation is the twin for a
// schema it reads through a reference, so it is held here directly.
const ctx = { lookupSchema: () => undefined } as unknown as ResourceContext;
const resource = (schema: unknown) =>
  ({ metadata: { name: "extract" }, model: {}, schema }) as never;

describe("Ai.StructuredOutput creation", () => {
  it("refuses a schema that is not an object at its root", async () => {
    await expect(create(resource({ schema: { type: "array" } }), ctx)).rejects.toMatchObject({
      code: "ERR_AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT",
    });
  });

  it("accepts an object schema", async () => {
    await expect(create(resource({ schema: { type: "object" } }), ctx)).resolves.toBeDefined();
  });
});

describe("Ai.Subagent creation", () => {
  it("refuses a structuredOutput schema that is not an object at its root", async () => {
    const subagent = { metadata: { name: "report" }, description: "Reports.", structuredOutput: { schema: { schema: { type: "array" } } } };
    await expect(createSubagent(subagent, ctx)).rejects.toMatchObject({
      code: "ERR_AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT",
    });
  });
});
