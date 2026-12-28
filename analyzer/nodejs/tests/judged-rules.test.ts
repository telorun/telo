import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { beforeAll, describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import type { DeclarationFinding, DeclarationJudgement, JudgedLoad } from "../src/declaration-judgement.js";
import { registerLoadedGraph } from "../src/graph-registration.js";
import { JudgementRuleCost } from "../src/judgement-rules.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

// A stored document meets no controller of its own, so a rule of its kind that
// was not checked to its end refuses it, and one skipped over an expression is
// judged once the document is evaluated.

const kind = (name: string, rules: string, schema: string) => `---
kind: Telo.Definition
metadata: { name: ${name} }
extends: Telo.Provider
controllers: [pkg:npm/acme@1.0.0]
schema:
  type: object
  additionalProperties: false
${rules}  properties:
${schema}`;

const CELLS = `    cells:
      type: array
      items:
        type: object
        additionalProperties: false
        properties:
          name: { type: string, x-telo-eval: compile }
          size: { type: integer }
          drawn: { x-telo-eval: { mode: delegated, environment: Self.Drawing }, x-telo-context: { type: object, additionalProperties: false, properties: { row: { type: object } } } }
          shown: { type: string, x-telo-eval: runtime, x-telo-context: { type: object, additionalProperties: false, properties: { row: { type: string } } } }
`;

const APPLICATION = [
  "kind: Telo.Application\nmetadata: { name: Judging }\n---\nkind: Telo.CelEnvironment\nmetadata: { name: Drawing }\n",
  kind(
    "Grid",
    `  x-telo-resource-rules:
    - { in: /cells, condition: !cel "self.compared != true || self.cells.all(o, o.size >= 0)", code: CELLS_COMPARED, message: compares. }
    - { in: /cells, condition: !cel "self.strict != true || this.missing == 1", code: CELL_STRICT, message: is strict. }
    - { in: /cells, groupBy: !cel "has(this.name) ? [this.name] : []", condition: !cel "group.size() == 1", code: CELL_NAME_DUPLICATE, message: repeats a name. }
    - { in: /cells, condition: !cel "!has(this.drawn) || this.drawn.expression != this.name", code: CELL_DRAWN, severity: warning, message: draws its name. }
    - { in: /cells, condition: !cel "!has(this.shown) || this.shown != 'x'", code: CELL_SHOWN, severity: warning, message: shows x. }
  x-telo-referrer-rules:
    - { referrer: Self.Page, in: /cells, condition: !cel "referrer.compared != true || self.cells.all(o, o.size >= 0)", code: PAGE_CELLS_COMPARED, message: compares. }
    - { referrer: Self.Page, in: /cells, condition: !cel "referrer.strict != true || this.missing == 1", code: PAGE_CELL_STRICT, message: is strict. }
    - { referrer: Self.Page, in: /cells, groupBy: !cel "has(this.name) ? [this.name] : []", condition: !cel "referrer.unique != true || group.size() == 1", code: PAGE_CELL_DUPLICATE, message: repeats a name. }
`,
    `    compared: { type: boolean, default: false }
    strict: { type: boolean, default: false }
${CELLS}`,
  ),
  kind(
    "Page",
    "",
    `    compared: { type: boolean, default: false }
    strict: { type: boolean, default: false }
    unique: { type: boolean, default: false }
    grids: { type: array, items: { x-telo-ref: { kind: Self.Grid, use: dependency } } }
`,
  ),
].join("");

const cel = (source: string) => makeTaggedSentinel("cel", source);
const cells = (count: number) => Array.from({ length: count }, (_, i) => ({ name: `n${i}`, size: i }));
const grid = (fields: Record<string, unknown>) => ({ kind: "Judging.Grid", compared: false, strict: false, ...fields });
const page = (fields: Record<string, unknown>) => ({ kind: "Judging.Page", compared: false, strict: false, unique: false, ...fields });

let load: JudgedLoad;
let analyzer: StaticAnalyzer;

beforeAll(async () => {
  const { graph } = await loadGenerated("judged-rules.yaml", APPLICATION);
  const registry = new AnalysisRegistry();
  const { registration, manifests, moduleDocuments, applicationSources } = registerLoadedGraph(graph, registry);
  analyzer = new StaticAnalyzer();
  const found = analyzer.analyzeRegistered(manifests, { moduleDocuments, applicationSources }, registration);
  expect(found.filter((d) => d.severity === 1)).toEqual([]);
  load = { manifests, registration, moduleDocuments, applicationSources };
}, 120_000);

const PLACEMENT = { module: "Judging" };
const document = (written: Record<string, unknown>) => ({ metadata: { name: "drawn" }, ...written }) as unknown as ResourceManifest;
const judge = (written: Record<string, unknown>, judgement?: DeclarationJudgement) =>
  analyzer.judgeDeclaration(load, document(written), PLACEMENT, judgement);

/** What a finding tells the document's author, its rule and limit beside it. */
const told = (found: readonly DeclarationFinding[]) =>
  found.map(({ code, pointer, severity, message, diagnostic }) => {
    const { rule, limit, maximum } = diagnostic.data as Record<string, unknown>;
    return { code, pointer, severity, message, rule, ...(limit ? { limit, maximum } : {}) };
  });

const unfinished = (rule: string, pointer: string, maximum = 1_000_000) => ({
  code: "PREPARED_LIMIT_EXCEEDED",
  pointer,
  severity: "error",
  message: `The rule '${rule}' was not checked to its end, because this holds too much for it. Shorten the list, or split the document.`,
  rule,
  limit: "rules",
  maximum,
});

describe("a rule that could not be checked refuses the document it judges", () => {
  it("at its list where it spent its budget", () => {
    expect(told(judge(grid({ compared: true, cells: cells(2_000) })))).toEqual([unfinished("CELLS_COMPARED", "/cells")]);
  });

  it("at the element where it failed, saying the mistake is the rule's", () => {
    const [found, ...rest] = told(judge(grid({ strict: true, cells: cells(2) })));
    expect(rest).toEqual([]);
    expect(found).toMatchObject({ code: "RESOURCE_RULE_INVALID", pointer: "/cells/0", severity: "error", rule: "CELL_STRICT" });
    expect(found!.message).toMatch(/^The rule 'CELL_STRICT' could not be checked here: .*[^.]\. The mistake is in the rule, not in the document\.$/);
  });

  it("in a declaration it writes inline, by a referrer rule as by its own", () => {
    expect(told(judge(page({ grids: [grid({ compared: true, cells: cells(2_000) })] })))).toEqual([unfinished("CELLS_COMPARED", "/grids/0/cells")]);
    expect(told(judge(page({ compared: true, grids: [grid({ cells: cells(2_000) })] })))).toEqual([unfinished("PAGE_CELLS_COMPARED", "/grids/0/cells")]);
    expect(told(judge(page({ strict: true, grids: [grid({ cells: cells(2) })] })))).toMatchObject([
      { code: "REFERRER_RULE_INVALID", pointer: "/grids/0/cells/0", severity: "error", rule: "PAGE_CELL_STRICT" },
    ]);
  });

  it("once all its rules spent ten times one rule's budget together, after which none runs", () => {
    const grids = Array.from({ length: 12 }, () => grid({ compared: true, cells: cells(700) }));
    const found = told(judge(page({ grids })));
    expect(found.every((each) => each.rule === "CELLS_COMPARED")).toBe(true);
    expect(found.filter((each) => each.maximum === 10_000_000)).toHaveLength(1);
    expect(found.length).toBeLessThan(12);
  });

  it("and leaves a failure on data its schema refuses to the schema", () => {
    const found = judge(grid({ cells: [{ size: "x" }], compared: true }));
    expect(found.map((each) => `${each.code} ${each.pointer}`)).toEqual(["SCHEMA_VIOLATION /cells/0/size"]);
  });
});

describe("a rule skipped over an expression", () => {
  const judgedTwice = (written: Record<string, unknown>, evaluated: Record<string, unknown>) => {
    const judgement = { untrusted: true, ruleCost: new JudgementRuleCost() };
    const found = judge(written, judgement);
    expect(found.filter((each) => each.severity === "error")).toEqual([]);
    return { found, settled: analyzer.judgeEvaluatedRules(load, document(written), PLACEMENT, judgement, found, document(evaluated)) };
  };
  const summary = (found: readonly DeclarationFinding[]) => told(found).map((each) => `${each.code} ${each.pointer} ${each.rule}`);

  it("is judged on the values the document's creation gave it, by a rule of its own and of its referrer", () => {
    const written = [{ name: cel("'a'") }, { name: "a" }, { name: cel("'b'") }];
    const evaluated = [{ name: "a" }, { name: "a" }, { name: "b" }];
    const own = judgedTwice(grid({ cells: written }), grid({ cells: evaluated }));
    expect(summary(own.found).filter((each) => each.endsWith("DUPLICATE"))).toEqual(["RESOURCE_RULE_SKIPPED /cells/0 CELL_NAME_DUPLICATE", "RESOURCE_RULE_SKIPPED /cells/2 CELL_NAME_DUPLICATE"]);
    expect(summary(own.settled)).toEqual(["RESOURCE_RULE_VIOLATED /cells/0 CELL_NAME_DUPLICATE", "RESOURCE_RULE_VIOLATED /cells/1 CELL_NAME_DUPLICATE"]);

    const held = judgedTwice(page({ unique: true, grids: [grid({ cells: written })] }), page({ unique: true, grids: [grid({ cells: evaluated })] }));
    expect(summary(held.settled).sort()).toEqual([
      "REFERRER_RULE_VIOLATED /grids/0/cells/0 PAGE_CELL_DUPLICATE",
      "REFERRER_RULE_VIOLATED /grids/0/cells/1 PAGE_CELL_DUPLICATE",
      "RESOURCE_RULE_VIOLATED /grids/0/cells/0 CELL_NAME_DUPLICATE",
      "RESOURCE_RULE_VIOLATED /grids/0/cells/1 CELL_NAME_DUPLICATE",
    ]);
  });

  it("stays skipped where the expression is evaluated per call, and every other finding stands", () => {
    const shown = { name: "s", shown: cel("row") };
    const { found, settled } = judgedTwice(grid({ cells: [shown, { name: cel("'a'") }, { name: "x", shown: "x" }] }), grid({ cells: [shown, { name: "a" }, { name: "x", shown: "x" }] }));
    expect(summary(found)).toContain("RESOURCE_RULE_VIOLATED /cells/2 CELL_SHOWN");
    expect(summary(settled)).toEqual(["RESOURCE_RULE_SKIPPED /cells/0 CELL_SHOWN", "RESOURCE_RULE_VIOLATED /cells/2 CELL_SHOWN"]);
  });

  it("reads a field the document's consumer evaluates as it was written", () => {
    const { settled } = judgedTwice(
      grid({ cells: [{ name: cel("'row.x'"), drawn: cel("row.x") }] }),
      // As its controller receives it.
      grid({ cells: [{ name: "row.x", drawn: { expression: "row.x", chain: ["row", "x"] } }] }),
    );
    expect(summary(settled)).toEqual(["RESOURCE_RULE_VIOLATED /cells/0 CELL_DRAWN"]);
  });

  it("is answered as it was found where no rule was skipped", () => {
    const { found, settled } = judgedTwice(grid({ cells: cells(3) }), grid({ cells: cells(3) }));
    expect(settled).toBe(found);
  });
});
