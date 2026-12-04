import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import type { AnalysisDiagnostic } from "../src/types.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/**
 * A contract node typed by a synthesizing node of the instance
 * (`x-telo-value-schema-from` landing on `x-telo-synthesized-schema`), read by
 * a consumer through `x-telo-context-ref-from`, and a string held to the
 * properties a synthesized schema declares (`x-telo-property-name-of`).
 */

const FIXTURE = join(ROOT, "analyzer/nodejs/tests/__fixtures__/synthesized-schema/telo.yaml");

async function analysis(): Promise<AnalysisDiagnostic[]> {
  const loaded = await loadFile(FIXTURE);
  return new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
}

const findings = (diagnostics: AnalysisDiagnostic[]) =>
  diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { resource?: { name?: string } }).resource?.name} ${(d.data as { path?: string }).path}: ${d.message}`)
    .sort();

describe("a synthesized schema read where its value is consumed", () => {
  it("types each row's labels from the expression and refuses a name it does not declare", async () => {
    expect(findings(await analysis())).toEqual([
      // A label the grouping dropped, read and formatted.
      'CEL_UNKNOWN_FIELD droppedLabel condition: Acme.Rule/droppedLabel: !cel: "reasn" is not declared here (declared: reason)',
      // A grouping over a name with no declared columns keeps what it names.
      'CEL_UNKNOWN_FIELD groupedWireName condition: Acme.Rule/groupedWireName: !cel: "other" is not declared here (declared: anything)',
      // The expression read directly, as a property map and as one value.
      "CEL_UNKNOWN_FIELD probed check: Acme.Probe/probed: !cel: 'labels.regoin' is not defined (available: reason)",
      "CEL_UNKNOWN_FIELD probed check: Acme.Probe/probed: !cel: 'row.regoin' is not defined (available: reason)",
      "MESSAGE_PLACEHOLDER_UNBOUND droppedLabel annotations.summary: Acme.Rule/droppedLabel: the text at 'annotations.summary' is refused: no value is given for region, which the message reads, but this text is formatted with the values its sources give — 'sample/labels' gives {$reason}; 'sample/value' gives {$value} — name only those.",
      "PROPERTY_NAME_UNDECLARED undeclaredGroup source.expr.group[0]: Acme.Rule/undeclaredGroup: 'reasn' names no property of the schema it is held to, which declares 'reason', 'region'",
    ]);
  }, 120_000);
});

describe("the annotations' strict half", () => {
  it("refuses each misplaced or malformed annotation at the kind or shape declaring it", async () => {
    const loaded = await loadFile(join(ROOT, "analyzer/nodejs/tests/__fixtures__/synthesized-schema/invalid/telo.yaml"));
    const diagnostics = new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    expect(findings(diagnostics.filter((d) => d.code === "SYNTHESIZED_SCHEMA_INVALID" || d.code === "PROPERTY_NAME_OF_INVALID"))).toEqual([
      "PROPERTY_NAME_OF_INVALID Kind schema.properties.badNames.x-telo-property-name-of: Telo.Definition 'Kind' declares 'schema.properties.badNames.x-telo-property-name-of': '1/count' names no string or list of strings",
      "PROPERTY_NAME_OF_INVALID Kind schema.properties.notAString.x-telo-property-name-of: Telo.Definition 'Kind' declares 'schema.properties.notAString.x-telo-property-name-of': it is on a node that is no string — it names a property, so it sits on a 'type: string' node (on 'items' for a list of names)",
      "SYNTHESIZED_SCHEMA_INVALID Kind schema.properties.plain.x-telo-synthesized-schema: Telo.Definition 'Kind' declares 'schema.properties.plain.x-telo-synthesized-schema': '1/count' reaches neither a type field (a reference slot) nor a node carrying 'x-telo-synthesized-schema'",
      "SYNTHESIZED_SCHEMA_INVALID Kind schema.properties.unknownKey.x-telo-synthesized-schema: Telo.Definition 'Kind' declares 'schema.properties.unknownKey.x-telo-synthesized-schema': the expression has 'extra', which is not a key of 'omit' — it takes 'omit', 'names'",
      "SYNTHESIZED_SCHEMA_INVALID Shape schema.properties.pick.x-telo-synthesized-schema: Telo.JsonSchema 'Shape' declares 'schema.properties.pick.x-telo-synthesized-schema': '2/elsewhere' climbs 2 levels from the annotated value, out of the named shape holding it",
      "SYNTHESIZED_SCHEMA_INVALID Shape schema.properties.union.anyOf[0].x-telo-synthesized-schema: Telo.JsonSchema 'Shape' declares 'schema.properties.union.anyOf[0].x-telo-synthesized-schema': it is on a branch of an 'anyOf'; a union whose branches synthesize must be a 'oneOf', so one branch decides what a value stands for",
    ]);
  }, 120_000);
});
