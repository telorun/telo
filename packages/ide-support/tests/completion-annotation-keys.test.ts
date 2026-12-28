import { AnalysisRegistry } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { buildCompletions } from "../src/completions/build.js";
import { buildHover } from "../src/hover/build-hover.js";

const DEFINITION = `kind: Telo.Definition
metadata: { name: Router }
extends: Telo.Mount
schema:
  type: object
  properties:
    handler:
      x-telo-ref:
        kind: Telo.Operation
        |
  x-telo-referrer-rules:
    - referrer: Telo.Service
      |
      condition: "true"
      code: R
      message: m
`;

async function complete(text: string) {
  const offset = text.indexOf("|");
  const clean = text.slice(0, offset) + text.slice(offset + 1);
  const before = clean.slice(0, offset).split("\n");
  return buildCompletions(clean, before.length - 1, before[before.length - 1]!.length, new AnalysisRegistry());
}

describe("completion inside an annotation's own mapping", () => {
  it("offers `passes` with its description inside an x-telo-ref mapping", async () => {
    const results = await complete(DEFINITION.replace(/\n {6}\|(?=\n)/, ""));
    const passes = results.find((r) => r.label === "passes");
    expect(passes?.documentation).toContain("input members");
  });

  it("offers `resolveInputs` and `in` inside an x-telo-referrer-rules entry", async () => {
    const results = await complete(DEFINITION.replace(/\n {8}\|(?=\n)/, ""));
    const labels = results.map((r) => r.label);
    expect(labels).toContain("resolveInputs");
    expect(labels).toContain("in");
    expect(labels).not.toContain("referrer");
  });
});

describe("completion inside a resource rule", () => {
  it("offers `groupBy` beside what the rule writes already", async () => {
    const results = await complete(`kind: Telo.Definition
metadata: { name: Grid }
extends: Telo.Provider
schema:
  type: object
  x-telo-resource-rules:
    - in: /cells
      |
      condition: "true"
`);
    expect(results.find((r) => r.label === "groupBy")?.documentation).toContain("`group`");
    expect(results.map((r) => r.label)).not.toContain("in");
  });
});

describe("hover on an annotation's own keys", () => {
  const text = DEFINITION.replace(/ *\|\n/g, "").replace("kind: Telo.Operation", "kind: Telo.Operation\n        passes: {}").replace("      condition", "      resolveInputs: []\n      condition");
  it("shows the description of `passes` and `resolveInputs`", () => {
    for (const [needle, expected] of [["passes", "input members"], ["resolveInputs", "JSON Pointers"]] as const) {
      const idx = text.indexOf(needle) + 2;
      const before = text.slice(0, idx).split("\n");
      const hover = buildHover(text, before.length - 1, before[before.length - 1]!.length, new AnalysisRegistry());
      expect(hover?.contents).toContain(expected);
    }
  });
});
