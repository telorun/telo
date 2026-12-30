import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { registerLoadedGraph } from "../src/graph-registration.js";
import type { DeclarationTyping } from "../src/rule-failing-read.js";
import { evaluateReferrerRules, validateReferrerRuleDeclarations } from "../src/validate-referrer-rules.js";
import { evaluateResourceRules, reportResourceRules, validateResourceRuleDeclarations } from "../src/validate-resource-rules.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

/** `groupBy:` with `group`: the elements of a list sharing a key, in both rule families. */

const cel = (source: string) => makeTaggedSentinel("cel", source);

const schema = (groupBy: unknown, condition: string, extra: Record<string, unknown> = {}) => ({
  type: "object",
  properties: { cells: { type: "array", items: { type: "object" } }, limit: { type: "integer" } },
  "x-telo-resource-rules": [
    { in: "/cells", groupBy, condition: cel(condition), code: "GROUPED", message: "shares its key.", ...extra },
  ],
});

const grid = (cells: unknown[], extra: Record<string, unknown> = {}): ResourceManifest =>
  ({ kind: "Acme.Grid", metadata: { name: "grid" }, cells, ...extra }) as unknown as ResourceManifest;

const NAMED = cel("has(this.name) ? [this.name] : []");
const ALONE = "group.size() == 1";

/** Each finding as `<kind> <path>`. */
const told = (cells: unknown[], groupBy: unknown = NAMED, condition = ALONE, extra: Record<string, unknown> = {}) =>
  evaluateResourceRules(grid(cells), schema(groupBy, condition, extra)).map((f) => `${f.kind} ${"path" in f ? f.path : ""}`);

describe("a rule grouping the elements it iterates", () => {
  it("reports each element of a group, and none that stands alone or has no key", () => {
    expect(told([{ name: "a" }, { name: "b" }, { name: "a" }, {}, {}])).toEqual(["violation cells[0]", "violation cells[2]"]);
  });

  it("binds the group in written order, the element included, to the condition and the message", () => {
    const message = makeTaggedSentinel("interpolate", "is one of ${{ group.map(g, g.id).join(', ') }}.");
    const found = evaluateResourceRules(
      grid([{ id: "1", name: "a" }, { id: "2", name: "b" }, { id: "3", name: "a" }]),
      schema(NAMED, "group[0].id == this.id", { message }),
    );
    expect(found).toMatchObject([{ path: "cells[2]", message: "is one of 1, 3." }]);
  });

  it("joins the elements sharing any one of several keys, each once", () => {
    const message = makeTaggedSentinel("interpolate", "${{ group.map(g, g.id).join('') }}");
    const cells = [
      { id: "1", keys: ["a"] },
      { id: "2", keys: ["b", "a"] },
      { id: "3", keys: ["b"] },
      { id: "4", keys: ["c", "c"] },
    ];
    const found = evaluateResourceRules(grid(cells), schema(cel("this.keys"), "false", { message }));
    expect(found.map((f) => (f.kind === "violation" ? f.message : f.kind))).toEqual(["12", "123", "23", "4"]);
  });

  it("calls two keys equal where the rule's == does", () => {
    const pairs: [unknown, unknown, boolean][] = [
      [1, 1, true],
      ["1", 1, false],
      [["a", 1], ["a", 1.0], true],
      [["a", 1], ["a", 2], false],
      [{ x: 1, y: null }, { y: null, x: 1 }, true],
      [true, "true", false],
      [null, null, true],
    ];
    for (const [a, b, same] of pairs) {
      const cells = [{ name: a }, { name: b }];
      expect([a, b, told(cells, cel("[this.name]")).length > 0]).toEqual([a, b, same]);
      expect([a, b, told(cells, cel("[this.name]"), "self.cells[0].name == self.cells[1].name").length === 0]).toEqual([a, b, same]);
    }
    // An unsigned integer and a double of one value, and two not-a-numbers.
    expect(told([{ at: 1 }, { at: 2 }], cel("[this.at == 1 ? dyn(1u) : dyn(1.0)]"))).toHaveLength(2);
    expect(told([{}, {}], cel("[0.0 / 0.0]"))).toEqual([]);
  });

  it("skips an element whose key is not known yet alone, and judges the others", () => {
    expect(told([{ name: "a" }, { name: cel("variables.name") }, { name: "a" }])).toEqual([
      "violation cells[0]",
      "skipped cells[1]",
      "violation cells[2]",
    ]);
  });

  it("counts a group whatever its elements hold, and reads of them what the condition names", () => {
    const cells = [
      { name: "a", note: cel("variables.note"), first: true },
      { name: "a", note: "x", first: true },
    ];
    expect(told(cells)).toEqual(["violation cells[0]", "violation cells[1]"]);
    expect(told(cells, NAMED, "group.filter(g, g.first).size() <= 1")).toEqual(["violation cells[0]", "violation cells[1]"]);
    expect(told(cells, NAMED, "group.all(g, g.note == 'x')")).toEqual(["skipped cells[0]", "skipped cells[1]"]);
  });

  it("is a defect of the rule where the expression fails or answers no list", () => {
    const failed = (groupBy: string) => {
      const findings = evaluateResourceRules(grid([{ name: "a" }, { note: "b" }]), schema(cel(groupBy), ALONE));
      expect(findings).toMatchObject([{ kind: "failed", in: "groupBy" }]);
      return reportResourceRules(grid([]), undefined, findings, true)[0]!.message;
    };
    expect(failed("[this.name]")).toContain("failed to evaluate its 'groupBy': ");
    expect(failed("this.?name.orValue('b')")).toContain("it answered a string, not a list of keys");
  });

  it("judges a list of thousands within the rule's one budget, and stops where its groups cost more", () => {
    const cells = Array.from({ length: 20_000 }, (_, i) => ({ name: `n${i}`, keys: [i % 2, 2 + (i % 3), 5 + (i % 5)] }));
    cells[19_999]!.name = "n0";
    expect(told(cells)).toEqual(["violation cells[0]", "violation cells[19999]"]);
    const joined = evaluateResourceRules(grid(cells), schema(cel("this.keys"), "group.all(g, has(g.name))"));
    expect(joined).toMatchObject([{ kind: "over-budget" }]);
    expect(reportResourceRules(grid([]), undefined, joined, true)[0]!.message).toContain(
      "Simplify the condition, or compare the elements of a list with `groupBy`.",
    );
  });
});

describe("what the elements of two alternating groups cost", () => {
  /** How often a cell's field is read judging `count` cells, half in each group. */
  const reads = (count: number, condition: string, typing?: DeclarationTyping): number => {
    let read = 0;
    const cells = Array.from({ length: count }, (_, i) =>
      Object.defineProperty({ name: `g${i % 2}` }, "size", { enumerable: true, get: () => (read++, 1) }),
    );
    const written = evaluateResourceRules(grid(cells), schema(NAMED, condition), undefined, undefined, undefined, undefined, undefined, typing);
    expect(written).toEqual([]);
    expect(read).toBeGreaterThanOrEqual(count);
    return read;
  };

  it("is each group read once for the expressions it holds", () => {
    const condition = "size(group) > 0 || group[0].size == 1";
    expect(reads(800, condition)).toBeLessThanOrEqual(2.2 * reads(400, condition));
  });

  it("is each group read once for the data its schema refuses", () => {
    // `flag`, required and absent: every element fails on it, and none is the rule's failure.
    const cell = { type: "object", required: ["flag"], properties: { flag: {}, size: {} } };
    const typing: DeclarationTyping = {
      schemaOf: () => ({ schema: { properties: { cells: { type: "array", items: cell } } }, module: undefined }),
      shapeOf: () => undefined,
      // Reads the cell it judges, and refuses none.
      refusedByOwnKeywords: (_node, value) => Object.values(value as object).includes("refused"),
      isType: () => false,
    };
    const condition = "group.all(g, g.flag == 1)";
    expect(reads(800, condition, typing)).toBeLessThanOrEqual(2.2 * reads(400, condition, typing));
  });
});

describe("a groupBy: that cannot group", () => {
  const kind = (rules: Record<string, unknown>) =>
    ({ kind: "Telo.Definition", metadata: { name: "Grid", module: "Acme" }, extends: "Telo.Provider", schema: rules }) as unknown as ResourceManifest;
  const [rule] = schema(NAMED, ALONE)["x-telo-resource-rules"];
  const { in: _, ...uniterated } = rule!;
  const cases: [string, Record<string, unknown>, string][] = [
    ["has no in: to group", uniterated, "the rule must also declare 'in:'"],
    ["is written without !cel", { ...rule, groupBy: "[this.name]" }, "written with the !cel tag"],
    ["answers no list", { ...rule, groupBy: cel("'a' + 'b'") }, "answers 'string', not a list of keys"],
    ["reads the group it makes", { ...rule, groupBy: cel("[group.size()]") }, "group"],
  ];

  it.each(cases)("is refused at the kind where it %s, in both families", (_name, written, says) => {
    const own = validateResourceRuleDeclarations(kind({ ...schema(NAMED, ALONE), "x-telo-resource-rules": [written] }));
    const referrer = validateReferrerRuleDeclarations(kind({ ...schema(NAMED, ALONE), "x-telo-resource-rules": undefined, "x-telo-referrer-rules": [written] }));
    expect(own).toMatchObject([{ path: "schema.x-telo-resource-rules[0].groupBy" }]);
    expect(own[0]!.message).toContain(says);
    expect(referrer).toMatchObject([{ path: "schema.x-telo-referrer-rules[0].groupBy", message: own[0]!.message }]);
  });

  it("is not refused written as the guide writes it", () => {
    expect(validateResourceRuleDeclarations(kind(schema(NAMED, ALONE)))).toEqual([]);
  });
});

describe("a module function called in groupBy:", () => {
  const application = (body: string) => `kind: Telo.Application
metadata: { name: Grids }
---
kind: Telo.Function
metadata: { name: keyOf }
params: [{ name: name, schema: { type: string } }]
returns: { schema: { type: string } }
body: !cel "${body}"
---
kind: Telo.Definition
metadata: { name: Grid }
extends: Telo.Provider
controllers: [pkg:npm/acme@1.0.0]
schema:
  type: object
  properties: { cells: { type: array, items: { type: object, properties: { name: { type: string } }, required: [name] } } }
  x-telo-resource-rules:
    - { in: /cells, groupBy: !cel "[Self.keyOf(this.name)]", condition: !cel "group.size() == 1", code: GROUPED, message: shares its key. }
---
kind: Self.Grid
metadata: { name: grid }
cells: [{ name: A }, { name: a }, { name: b }]
`;
  const errors = async (name: string, body: string) => {
    const { graph } = await loadGenerated(name, application(body));
    const registry = new AnalysisRegistry();
    const { registration, manifests, moduleDocuments } = registerLoadedGraph(graph, registry);
    return new StaticAnalyzer()
      .analyzeRegistered(manifests, { moduleDocuments }, registration)
      .filter((d) => d.severity === 1)
      .map((d) => `${d.code} ${(d.data as { path?: string }).path}`);
  };

  it("makes the keys, and is refused at the kind where it needs the running host", async () => {
    expect(await errors("rule-group-calls.yaml", "name.lowerAscii()")).toEqual(["RESOURCE_RULE_VIOLATED cells[0]", "RESOURCE_RULE_VIOLATED cells[1]"]);
    expect(await errors("rule-group-host-calls.yaml", "sha256(name)")).toContain("RESOURCE_RULE_INVALID schema.x-telo-resource-rules[0].groupBy");
  }, 60_000);
});

describe("a referrer rule grouping the elements it iterates", () => {
  const rules = (groupBy: string, condition: string) => ({
    type: "object",
    "x-telo-referrer-rules": [
      { in: "/cells", groupBy: cel(groupBy), condition: cel(condition), code: "GROUPED", message: "shares its key." },
    ],
  });
  const holder = (fields: Record<string, unknown>) => {
    const manifest = { kind: "Acme.Page", metadata: { name: "page" }, ...fields } as unknown as ResourceManifest;
    return { manifest, kind: "Acme.Page", name: "page", path: "grid" };
  };
  const evaluate = (groupBy: string, condition: string, cells: unknown[], fields: Record<string, unknown> = {}) =>
    evaluateReferrerRules(grid(cells), rules(groupBy, condition), [holder(fields)], () => true);

  it("reads the referrer in the key and the condition alike", () => {
    const cells = [{ name: "a", side: "l" }, { name: "a", side: "r" }, { name: "b", side: "l" }];
    const found = evaluate("referrer.sided ? [[this.name, this.side]] : [this.name]", "group.size() <= referrer.most", cells, { sided: false, most: 1 });
    expect(found).toMatchObject([
      { kind: "violation", element: "cells[0]" },
      { kind: "violation", element: "cells[1]" },
    ]);
    expect(evaluate("referrer.sided ? [[this.name, this.side]] : [this.name]", "group.size() <= referrer.most", cells, { sided: true, most: 1 })).toEqual([]);
  });

  it("skips an element whose key is not known yet alone, and names the element it failed at", () => {
    expect(evaluate("[this.name]", ALONE, [{ name: "a" }, { name: cel("variables.x") }, { name: "a" }]).map((f) => f.kind)).toEqual([
      "violation",
      "skipped",
      "violation",
    ]);
    expect(evaluate("[this.name]", ALONE, [{ name: "a" }, {}])).toMatchObject([{ kind: "failed", in: "groupBy", element: "cells[1]" }]);
  });
});
