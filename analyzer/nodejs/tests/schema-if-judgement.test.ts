import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { createAjv, schemaIfJudgement, shapeNodeValidator } from "../src/index.js";

/** A value not known yet in what is judged. */
const C = makeTaggedSentinel("cel", "variables.tool");

/** What `C` may turn out to be. */
const OUTCOMES = ["run_subagent", "a", "https://acme.example", 1, null, [], ["a"], {}, { a: 1 }, { b: "x" }];

const RUN = { contains: { const: "run_subagent" } };
const ALL_A = { items: { const: "a" } };

type Row = [schema: Record<string, any>, value: (c: unknown) => unknown, verdict: boolean | undefined];

const ROWS: Record<string, Row[]> = {
  contains: [
    [RUN, (c) => [c], undefined],
    [RUN, (c) => [c, "run_subagent"], true],
    [{ contains: { type: ["string", "null", "number", "array", "object"], not: {} } }, (c) => [c, "b"], false],
  ],
  not: [
    [{ not: RUN }, (c) => [c], undefined],
    [{ not: RUN }, (c) => [c, "run_subagent"], false],
    [{ not: ALL_A }, (c) => [c], undefined],
    [{ not: ALL_A }, (c) => [c, "b"], true],
    [{ not: { not: RUN } }, (c) => [c], undefined],
    [{ not: { not: RUN } }, (c) => [c, "run_subagent"], true],
    [{ not: { required: ["b"] } }, (c) => ({ a: c }), true],
  ],
  items: [
    [ALL_A, (c) => [c, "a"], undefined],
    [ALL_A, (c) => [c, "b"], false],
    [{ items: [{}, { const: "b" }], additionalItems: { const: "a" } }, (c) => [c, "b", "a"], true],
    [{ items: [{}], additionalItems: { const: "a" } }, (c) => ["b", c], undefined],
  ],
  counts: [
    [{ minItems: 2 }, (c) => [c], false],
    [{ maxItems: 2 }, (c) => [c, c], true],
    [{ uniqueItems: true }, (c) => [c, "a"], undefined],
    [{ uniqueItems: true }, (c) => [c, "b", "b"], false],
    [{ uniqueItems: true }, (c) => [{ k: 1, v: c }, { k: 2, v: "a" }], true],
  ],
  unions: [
    [{ anyOf: [{ const: ["a"] }, RUN] }, (c) => [c], undefined],
    [{ anyOf: [{ minItems: 1 }, RUN] }, (c) => [c], true],
    [{ anyOf: [{ minItems: 2 }, { type: "object" }] }, (c) => [c], false],
    [{ oneOf: [{ minItems: 1 }, RUN] }, (c) => [c], undefined],
    [{ oneOf: [{ minItems: 1 }, { type: "array" }, RUN] }, (c) => [c], false],
    [{ oneOf: [{ minItems: 1 }, { maxItems: 0 }] }, (c) => [c], true],
    [{ allOf: [{ minItems: 1 }, RUN] }, (c) => [c], undefined],
    [{ allOf: [{ minItems: 2 }, RUN] }, (c) => [c], false],
  ],
  conditions: [
    [{ if: RUN, then: { minItems: 2 }, else: { maxItems: 1 } }, (c) => [c], undefined],
    [{ if: RUN, then: { minItems: 2 } }, (c) => [c, "b"], true],
    [{ if: RUN, then: { minItems: 2 }, else: { minItems: 3 } }, (c) => [c], false],
  ],
  members: [
    [{ required: ["a"] }, (c) => ({ a: c }), true],
    [{ properties: { a: { const: 1 } } }, (c) => ({ a: c }), undefined],
    [{ properties: { a: { pattern: "^https" } } }, (c) => ({ a: c }), undefined],
    [{ properties: { a: { required: ["a"] } } }, (c) => ({ a: c }), undefined],
    [{ properties: { a: { description: "The tool." } } }, (c) => ({ a: c }), true],
    [{ patternProperties: { "^a": { const: 1 } }, additionalProperties: false }, (c) => ({ a: c }), undefined],
    [{ properties: { a: {} }, additionalProperties: false }, (c) => ({ a: c, b: 1 }), false],
    [{ propertyNames: { maxLength: 1 } }, (c) => ({ a: c }), true],
    [{ not: { propertyNames: { maxLength: 1 } } }, (c) => ({ long: c }), true],
    [{ dependencies: { a: ["b"] } }, (c) => ({ a: c }), false],
    [{ dependencies: { a: { properties: { a: { const: 1 } } } } }, (c) => ({ a: c }), undefined],
  ],
  content: [
    [{ const: { a: 1, b: 2 } }, (c) => ({ a: c, b: 2 }), undefined],
    [{ not: { const: { a: 1, b: 2 } } }, (c) => ({ a: c, b: 3 }), true],
  ],
  references: [
    [{ $defs: { Run: RUN }, not: { $ref: "#/$defs/Run" } }, (c) => [c], undefined],
    [{ $defs: { Run: RUN }, not: { $ref: "#/$defs/Run" } }, (c) => [c, "run_subagent"], false],
    [
      {
        $defs: {
          N: {
            required: ["a"],
            anyOf: [
              { required: ["child"], properties: { child: { $ref: "#/$defs/N" } } },
              { required: ["x"], properties: { x: { const: "a" } } },
            ],
          },
        },
        $ref: "#/$defs/N",
      },
      (c) => ({ a: 1, child: {}, x: c }),
      undefined,
    ],
  ],
};

describe("a schema's verdict on a value holding one not known yet", () => {
  const judge = schemaIfJudgement(shapeNodeValidator(() => undefined));
  for (const [keyword, rows] of Object.entries(ROWS)) {
    for (const [schema, value, verdict] of rows) {
      it(`${keyword}: ${JSON.stringify(schema)} on ${JSON.stringify(value("?"))} is ${verdict ?? "undecided"}`, () => {
        expect(judge({ schema, root: schema }, value(C), [])).toBe(verdict);
        // Decided is what the validator answers for every outcome; undecided, one of each.
        const validate = createAjv().compile(schema);
        const answers = new Set(OUTCOMES.map((outcome) => validate(value(outcome))));
        expect(answers).toEqual(new Set(verdict === undefined ? [true, false] : [verdict]));
      });
    }
  }

  it("is undecided where a schema meets itself again at the same place", () => {
    const schema = {
      $ref: "#/$defs/A",
      $defs: { A: { if: { properties: { a: { const: 1 } } }, then: { $ref: "#/$defs/A" } } },
    };
    expect(judge({ schema, root: schema }, { a: C }, [])).toBeUndefined();
  });
});
