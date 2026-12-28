import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

/**
 * `ExpressionMeasure` restates rules `Metrics.Query` holds over the same grammar, since a rule
 * is declared on the kind it judges. The two copies must stay one rule.
 */

const RESTATED = ["METRICS_COMPONENT_INVALID", "METRICS_HISTOGRAM_NOT_REDUCED", "METRICS_FUNCTION_INSTRUMENT_MISMATCH"];

function rules(manifest: string, kind: string, own: string) {
  const text = readFileSync(new URL(manifest, import.meta.url), "utf8");
  const definition = parseAllDocuments(text, { logLevel: "silent" })
    .map((document) => document.toJS())
    .find((document) => document.kind === "Telo.Definition" && document.metadata.name === kind);
  return RESTATED.map((code) => {
    const rule = definition.schema["x-telo-resource-rules"].find((one: { code: string }) => one.code === code);
    const kinds = Object.fromEntries(
      Object.entries(rule.kinds as Record<string, string[]>).map(([name, listed]) => [
        name,
        listed.map((entry) => entry.replace(/^Self\./, `${own}.`)).sort(),
      ]),
    );
    return { code, condition: rule.condition, message: rule.message, severity: rule.severity ?? "error", kinds };
  });
}

describe("the rules restated from Metrics.Query", () => {
  it("have the condition, message, severity and kinds of the originals", () => {
    expect(rules("../../telo.yaml", "ExpressionMeasure", "Metrics")).toEqual(
      rules("../../../metrics/telo.yaml", "Query", "Metrics"),
    );
  });
});
