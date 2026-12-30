import { describe, expect, it } from "vitest";
import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import type { DeclarationFinding, JudgedLoad } from "../src/declaration-judgement.js";
import { observeReachSiteReads } from "../src/definition-reference-reach.js";
import { registerLoadedGraph } from "../src/graph-registration.js";
import { resolvedReference } from "../src/resolved-reference.js";
import { observeShownPlaces } from "../src/shown-declaration.js";
import { evaluateResourceRules } from "../src/validate-resource-rules.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

// What judging one stored declaration costs, counted and never timed: what it
// reads of the load, and what each entry of a long list adds.

/** An application with a board kind, and `unrelated` kinds each with a resource. */
const application = (unrelated: number, title = "string"): string =>
  [
    "kind: Telo.Application",
    "metadata: { name: Judging }",
    ...["Handler", "Board"].flatMap((name) =>
      name === "Handler"
        ? ["---", "kind: Telo.Definition", "metadata: { name: Handler }", "extends: Telo.Operation", "controllers: [pkg:npm/acme@1.0.0]", "inputType: { type: object, properties: { at: { type: integer } } }", "schema: { type: object }"]
        : [
            "---",
            "kind: Telo.Definition",
            "metadata: { name: Board }",
            "extends: Telo.Provider",
            "controllers: [pkg:npm/acme@1.0.0]",
            "schema:",
            "  type: object",
            "  additionalProperties: false",
            "  x-telo-resource-rules:",
            "    - { in: /entries, condition: !cel \"!has(this.size) || this.size < 10\", code: BOARD_ENTRY_TOO_LARGE, message: An entry is smaller than ten. }",
            "  properties:",
            `    title: { type: ${title} }`,
            "    note: { type: integer }",
            "    labels: { type: object, additionalProperties: { type: string } }",
            "    entries:",
            "      type: array",
            "      items:",
            "        type: object",
            "        properties:",
            "          size: { type: integer }",
            "          beside: {}",
            "          handler: { x-telo-ref: { kind: Self.Handler, use: call, inputs: /inputs } }",
            "          inputs: { type: object, default: {} }",
            "          shown:",
            "            type: integer",
            "            x-telo-eval: runtime",
            "            x-telo-context: { type: object, additionalProperties: false, properties: { row: { type: integer } } }",
          ],
    ),
    "---",
    "kind: Self.Handler",
    "metadata: { name: handler }",
    ...Array.from({ length: unrelated }, (_, i) => [
      "---",
      "kind: Telo.Definition",
      `metadata: { name: Other${i} }`,
      "extends: Telo.Provider",
      "controllers: [pkg:npm/acme@1.0.0]",
      "schema: { type: object, properties: { value: { type: integer } } }",
      "---",
      `kind: Self.Other${i}`,
      `metadata: { name: other${i} }`,
      `value: ${i}`,
    ]).flat(),
    "",
  ].join("\n");

const PLACEMENT = { module: "Judging" };

interface Loaded {
  readonly load: JudgedLoad;
  readonly judge: (declaration: Record<string, unknown>) => DeclarationFinding[];
}

async function loaded(unrelated: number, title?: string): Promise<Loaded> {
  const { graph } = await loadGenerated(`judgement-cost-${unrelated}-${title ?? "string"}.yaml`, application(unrelated, title));
  const registry = new AnalysisRegistry();
  const { registration, manifests, moduleDocuments, applicationSources } = registerLoadedGraph(graph, registry);
  const analyzer = new StaticAnalyzer();
  analyzer.analyzeRegistered(manifests, { moduleDocuments, applicationSources }, registration);
  const load = { manifests, registration, moduleDocuments, applicationSources };
  return {
    load,
    judge: (declaration) =>
      analyzer.judgeDeclaration(load, { kind: "Judging.Board", metadata: { name: "drawn" }, ...declaration } as unknown as ResourceManifest, PLACEMENT),
  };
}

const told = (found: readonly DeclarationFinding[]) => found.map((f) => `${f.code} ${f.pointer}`);

/** Counts how often a field of each declaration of `load` is read. */
function countReads(load: JudgedLoad): { readonly of: (name: RegExp) => number; readonly reset: () => void } {
  const reads = new Map<string, number>();
  for (const m of load.manifests as Record<string, unknown>[]) {
    const name = String((m.metadata as { name?: unknown }).name);
    for (const key of Object.keys(m)) {
      let held = m[key];
      Object.defineProperty(m, key, {
        enumerable: true,
        configurable: true,
        get: () => {
          reads.set(name, (reads.get(name) ?? 0) + 1);
          return held;
        },
        set: (value: unknown) => {
          held = value;
        },
      });
    }
  }
  return {
    of: (name) => [...reads].filter(([each]) => name.test(each)).reduce((sum, [, count]) => sum + count, 0),
    reset: () => reads.clear(),
  };
}

const handler = () => resolvedReference("Judging.Handler", "handler");

describe("what a judgement reads of its load", () => {
  it("is what its declaration reaches, whatever else the application declares", async () => {
    const second = async (unrelated: number) => {
      const { load, judge } = await loaded(unrelated);
      expect(judge({ title: "One" })).toEqual([]);
      const reads = countReads(load);
      expect(judge({ title: "Two", entries: [{ size: 1, handler: handler(), inputs: { at: 1 } }] })).toEqual([]);
      return { unrelated: reads.of(/^other/i), all: reads.of(/./) };
    };
    const few = await second(1);
    const many = await second(500);
    expect(few.all).toBeGreaterThan(0);
    expect(many).toEqual({ unrelated: 0, all: few.all });
  }, 120_000);

  it("is the same on the hundredth judgement as on the first, and of the kinds a reload changed after it", async () => {
    const refused = { title: 1, note: makeTaggedSentinel("cel", "rows"), entries: [{ size: 1 }, { size: 12 }] };
    const before = await loaded(3);
    const first = before.judge(refused);
    expect(told(first).sort()).toEqual(["CEL_UNKNOWN_IDENTIFIER /note", "RESOURCE_RULE_VIOLATED /entries/1", "SCHEMA_VIOLATION /title"]);
    for (let i = 2; i <= 100; i++) expect(before.judge(refused)).toEqual(first);

    const after = await loaded(3, "integer");
    expect(told(after.judge(refused))).toEqual(told(first).filter((each) => each !== "SCHEMA_VIOLATION /title"));
    expect(before.judge(refused)).toEqual(first);
  }, 120_000);
});

describe("twice the entries of a list are at most 2.5 times the work", () => {
  it("each holding a call with its arguments and an expression", async () => {
    const { judge } = await loaded(0);
    const sitesRead = (count: number) => {
      let read = 0;
      const stop = observeReachSiteReads((sites) => (read += sites));
      try {
        const entries = Array.from({ length: count }, (_, at) => ({ size: 1, handler: handler(), inputs: { at }, shown: makeTaggedSentinel("cel", "row + 1") }));
        expect(judge({ entries })).toEqual([]);
        return read;
      } finally {
        stop();
      }
    };
    const once = sitesRead(60);
    expect(once).toBeGreaterThan(0);
    expect(sitesRead(120) / once).toBeLessThanOrEqual(2.5);
  }, 120_000);

  it("each a member of one mapping, holding an expression", async () => {
    const { judge } = await loaded(0);
    const shown = (count: number) => {
      let places = 0;
      const stop = observeShownPlaces(() => places++);
      try {
        const labels = Object.fromEntries(Array.from({ length: count }, (_, at) => [`k${at}`, makeTaggedSentinel("cel", `'${at}'`)]));
        expect(judge({ labels })).toEqual([]);
        return places;
      } finally {
        stop();
      }
    };
    const once = shown(60);
    expect(once).toBeGreaterThanOrEqual(60);
    expect(shown(120) / once).toBeLessThanOrEqual(2.5);
  }, 120_000);

  it("each failing a rule on a value its schema refuses", () => {
    const schema = {
      type: "object",
      properties: { entries: { type: "array", items: { type: "object", properties: { size: { type: "integer" } } } } },
    };
    const rule = { in: "/entries", condition: makeTaggedSentinel("cel", "self.entries.exists(e, e.size == 1) && this.size < 10"), code: "ENTRY_TOO_LARGE", message: "An entry is smaller than ten." };
    const visits = (count: number) => {
      let visited = 0;
      const entries = [{ size: 1 }, ...Array.from({ length: count }, () => ({ size: "large" }))].map(
        (each) => new Proxy(each, { get: (of, key) => (visited++, Reflect.get(of, key)) }),
      );
      const found = evaluateResourceRules(
        { kind: "Self.Board", metadata: { name: "drawn" }, entries } as unknown as ResourceManifest,
        { ...schema, "x-telo-resource-rules": [rule] },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          schemaOf: () => ({ schema, module: undefined }),
          shapeOf: () => undefined,
          refusedByOwnKeywords: (node, value) => node.type === "integer" && typeof value === "string",
          isType: () => false,
        },
      );
      expect(found).toEqual([]);
      return visited;
    };
    expect(visits(120) / visits(60)).toBeLessThanOrEqual(2.5);
  });
});
