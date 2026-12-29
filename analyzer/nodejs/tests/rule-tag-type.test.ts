import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/** `type(<value>)` answers for a value whose tag fixes its type; every other read
 *  of a value not known yet skips the rule. */

const doc = (value: unknown) => value as ResourceManifest;
const cel = (source: string) => makeTaggedSentinel("cel", source);

/** What `condition`, a rule of a resource whose `fields` holds `value` as `x`, is reported as. */
const verdict = (condition: string, value: unknown, over: { in?: string } = { in: "/fields" }) =>
  new StaticAnalyzer()
    .analyze(
      withSyntheticPositions([
        doc({ kind: "Telo.Library", metadata: { name: "Own", source: "own.yaml" } }),
        doc({
          kind: "Telo.Definition",
          metadata: { name: "Report", module: "Own", source: "own.yaml" },
          extends: "Telo.Provider",
          controllers: ["pkg:telo/local/js?path=./x.mjs#Report"],
          schema: {
            type: "object",
            additionalProperties: false,
            properties: { fields: { type: "object", additionalProperties: { "x-telo-eval": "runtime" } } },
            "x-telo-resource-rules": [{ ...over, condition: cel(condition), code: "FIELD", message: "is refused." }],
          },
        }),
        doc({ kind: "Own.Report", metadata: { name: "r" }, fields: { x: value } }),
      ]),
    )
    .filter((d) => String(d.code).startsWith("RESOURCE_RULE_"))
    .map((d) => d.code);

const HELD: string[] = [];
const VIOLATED = ["RESOURCE_RULE_VIOLATED"];
const SKIPPED = ["RESOURCE_RULE_SKIPPED"];

describe("a rule asking only for the type of a tagged value", () => {
  it.each([
    ["sql", "SELECT ${{ variables.a }}", "map"],
    ["interpolate", "row ${{ variables.a }}", "string"],
    ["include-text", "query.sql", "string"],
    ["include-bytes", "logo.png", "bytes"],
  ])("is told what !%s fixes", (tag, source, type) => {
    const value = makeTaggedSentinel(tag, source);
    expect(verdict(`type(this) == ${type}`, value)).toEqual(HELD);
    expect(verdict(`type(this) != ${type}`, value)).toEqual(VIOLATED);
  });

  it.each([
    ["cel", "variables.a"],
    ["module-path", "logo.png"],
  ])("still skips over !%s, whose type the tag leaves open", (tag, source) => {
    expect(verdict("type(this) == string", makeTaggedSentinel(tag, source))).toEqual(SKIPPED);
  });

  it("is told so through a member and through each element of a collection", () => {
    const held = { sql: makeTaggedSentinel("sql", "a") };
    expect(verdict("!has(this.sql) || type(this.sql) == string", held)).toEqual(VIOLATED);
    expect(verdict("self.fields.x.all(field, type(field) == map)", [held.sql], {})).toEqual(HELD);
  });
});

describe("any other read of such a value", () => {
  const sql = { sql: makeTaggedSentinel("sql", "x") };

  it.each([
    "this.sql.startsWith('x')",
    "type(this.sql) == string || this.sql.startsWith('x')",
    "type(this.sql) == string || this.sql == 'x'",
    "type(this.sql.fragments) == list",
    "size([type(this.sql), this.sql]) == 2",
  ])("skips the rule: %s", (condition) => {
    expect(verdict(condition, sql)).toEqual(SKIPPED);
  });
});
