import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

type Json = Record<string, any>;

const kind = (manifest: string, name: string): Json =>
  parseAllDocuments(readFileSync(new URL(manifest, import.meta.url), "utf8"), { logLevel: "silent" })
    .map((doc) => doc.toJS() as Json)
    .find((doc) => doc.metadata?.name === name && doc.schema)!;

it("judges a dataset that writes no limits by the defaults of its schema", () => {
  const { schema } = kind("../../telo.yaml", "ChartPanel");
  const { condition } = schema["x-telo-resource-rules"].find((rule: Json) => rule.code === "SEMANTIC_LAYER_LIMIT_EXCEEDED");
  const assumed = [...condition.matchAll(/this\.dataset\.limits\.(\w+) : (\d+)/g)].map(([, name, value]) => [name, Number(value)]);

  const { properties } = kind("../../../semantic-layer/telo.yaml", "Dataset").schema.properties.limits;
  expect(assumed).toEqual([
    ["dimensions", properties.dimensions.default],
    ["measures", properties.measures.default],
  ]);
});
