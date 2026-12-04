import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { SchemaSynthesis } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { evaluateInstant, evaluateRange, type SampleReader } from "../src/promql/evaluator.js";
import type { Matcher } from "../src/promql/expression.js";
import type { FloatHistogram } from "../src/promql/native-histogram.js";
import { matcherMatches, parsePromql } from "../src/promql/parser.js";
import { compareLabels, labelsKey, type RawSeries, type Sample, type Series } from "../src/promql/values.js";
import { parseScript, type Evaluation, type ExpectedSeries } from "./promql-test-script.js";

const conformance = new URL("../../conformance/", import.meta.url);
const skips = JSON.parse(readFileSync(new URL("skips.json", conformance), "utf8")) as {
  files: Record<string, string>;
  promqltest: Record<string, string>;
};
/** With `PROMQL_LABEL_KEYS=<file>`, every evaluation's result label keys are written there. */
const labelKeysOut = process.env.PROMQL_LABEL_KEYS;
const labelKeys: Record<string, { expr: string; labelKeys: string[][] }> = {};

class MemoryReader implements SampleReader {
  constructor(readonly series = new Map<string, RawSeries>()) {}

  snapshot(): MemoryReader {
    return new MemoryReader(new Map(this.series));
  }

  load(series: RawSeries[]) {
    for (const s of series) {
      const key = labelsKey(s.labels);
      const existing = this.series.get(key);
      if (existing) this.series.set(key, { labels: s.labels, samples: [...existing.samples, ...s.samples].sort((a, b) => a.t - b.t) });
      else this.series.set(key, { labels: s.labels, samples: [...s.samples] });
    }
  }

  select(matchers: Matcher[], start: number, end: number): RawSeries[] {
    return [...this.series.values()]
      .filter((s) => matchers.every((m) => matcherMatches(m, s.labels[m.label] ?? "")))
      .map((s) => ({ labels: s.labels, samples: s.samples.filter((p) => p.t >= start && p.t <= end) }))
      .sort((a, b) => compareLabels(a.labels, b.labels));
  }
}

/**
 * The labels dimension: every series an evaluation yields carries only the
 * labels the expression's synthesized schema (`x-telo-synthesized-schema` on
 * `Metrics.Expression`) declares, when that schema is closed, and every label
 * it requires, each typed as text. The metric name is not a label of a query's
 * result.
 */
const moduleDocuments = parseAllDocuments(readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8")).map(
  (doc) => doc.toJS({ maxAliasCount: -1 }) as Record<string, any>,
);
const documentNamed = (kind: string, name: string) => moduleDocuments.find((d) => d.kind === kind && d.metadata?.name === name)!;
const querySchema = documentNamed("Telo.Definition", "Query").schema;
const expressionSchema = documentNamed("Telo.JsonSchema", "Expression").schema;
const labelSynthesis = new SchemaSynthesis({
  kindSchemaOf: () => querySchema,
  shapesFor: () => (id: string) => (id.endsWith("/Expression") ? expressionSchema : undefined),
  declarationAt: () => undefined,
  typeSchemaOf: () => undefined,
});

const TARGET_LABELS = ["job", "instance"];

function checkLabels(tree: unknown, labelSets: Record<string, string>[]): void {
  const schema = labelSynthesis.schemaAt({ kind: "Metrics.Query", metadata: { name: "conformance" }, expr: tree }, ["expr"]);
  expect(schema, "the expression synthesizes no label schema").toBeDefined();
  const declared = new Set(Object.keys(schema!.properties ?? {}));
  const required: string[] = schema!.required ?? [];
  for (const labels of labelSets) {
    const keys = Object.keys(labels).filter((key) => key !== "__name__");
    if (schema!.additionalProperties === false) {
      expect(keys.filter((key) => !declared.has(key)), `labels outside ${JSON.stringify([...declared])}`).toEqual([]);
    }
    // A series with no target has no `job` / `instance`; `Metrics.Query` fills them in as `""`.
    expect(required.filter((key) => !keys.includes(key) && !TARGET_LABELS.includes(key)), `required labels missing from ${JSON.stringify(keys)}`).toEqual([]);
    for (const key of keys) {
      const typed = schema!.properties?.[key] ?? schema!.additionalProperties;
      expect(typed?.type, `label '${key}' is not typed as text`).toBe("string");
    }
  }
}

const OPTIONS = { lookbackDelta: 5 * 60_000, defaultSubqueryStep: 60_000 };

function almostEqual(a: number, b: number): boolean {
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const absSum = Math.abs(a) + Math.abs(b);
  const diff = Math.abs(a - b);
  if (a === 0 || b === 0 || absSum < 2.2250738585072014e-308) return diff < 1e-6 * 2.2250738585072014e-308;
  return diff / Math.min(absSum, Number.MAX_VALUE) < 1e-6;
}

function histogramMatches(expected: FloatHistogram, actual: FloatHistogram): boolean {
  if (expected.schema !== actual.schema || !almostEqual(expected.count, actual.count) || !almostEqual(expected.sum, actual.sum)) return false;
  if (expected.usesCustomBuckets() && JSON.stringify(expected.customValues) !== JSON.stringify(actual.customValues)) return false;
  if (expected.zeroThreshold !== actual.zeroThreshold || !almostEqual(expected.zeroCount, actual.zeroCount)) return false;
  const e = expected.compacted();
  const a = actual.compacted();
  for (const [me, ma] of [[e.positive, a.positive], [e.negative, a.negative]] as const) {
    if (me.size !== ma.size) return false;
    for (const [k, v] of me) if (!ma.has(k) || !almostEqual(v, ma.get(k)!)) return false;
  }
  return true;
}

function describeValue(v: number | FloatHistogram | undefined): string {
  if (v === undefined) return "_";
  if (typeof v === "number") return String(v);
  return JSON.stringify({ schema: v.schema, count: v.count, sum: v.sum, zc: v.zeroCount, zt: v.zeroThreshold, p: [...v.compacted().positive], n: [...v.compacted().negative], cv: v.customValues });
}

function checkInstant(ev: Evaluation, samples: Sample[]): void {
  const actual = samples.map((s) => ({ key: labelsKey(s.labels), value: (s.h ?? s.f) as number | FloatHistogram }));
  const expected = ev.expected.map((e) => ({ key: labelsKey(e.labels), value: e.values[0] }));
  const show = (list: { key: string; value: number | FloatHistogram | undefined }[]) => list.map((x) => `${x.key} ${describeValue(x.value)}`).sort().join("\n");
  expect(actual.length, `result\n${show(actual)}\nexpected\n${show(expected)}`).toBe(expected.length);
  if (ev.ordered) {
    actual.forEach((a, i) => expect(a.key, `order at ${i}`).toBe(expected[i]!.key));
  }
  for (const e of expected) {
    const a = actual.find((x) => x.key === e.key);
    expect(a, `missing ${e.key}; result\n${show(actual)}`).toBeDefined();
    const ok = typeof e.value === "number" ? typeof a!.value === "number" && almostEqual(e.value, a!.value) : e.value !== undefined && typeof a!.value !== "number" && histogramMatches(e.value, a!.value);
    expect(ok, `${e.key}: expected ${describeValue(e.value)}, got ${describeValue(a!.value)}`).toBe(true);
  }
}

function checkRange(ev: Evaluation, series: Series[]): void {
  const byKey = new Map(ev.expected.map((e) => [labelsKey(e.labels), e] as [string, ExpectedSeries]));
  for (const s of series) {
    const key = labelsKey(s.labels);
    const e = byKey.get(key);
    expect(e, `unexpected series ${key}: ${s.floats.map((p) => `${p.t}:${p.f}`).join(" ")}`).toBeDefined();
    const floats: [number, number][] = [];
    const hists: [number, FloatHistogram][] = [];
    e!.values.forEach((v, i) => {
      const t = ev.start + i * ev.step;
      if (v === undefined) return;
      if (typeof v === "number") floats.push([t, v]);
      else hists.push([t, v]);
    });
    const shown = `${key}: got ${s.floats.map((p) => `${p.t}:${p.f}`).join(" ")} ${s.histograms.map((p) => `${p.t}:${describeValue(p.h)}`).join(" ")}; expected ${e!.values.map(describeValue).join(" ")}`;
    expect(s.floats.length, shown).toBe(floats.length);
    expect(s.histograms.length, shown).toBe(hists.length);
    floats.forEach(([t, v], i) => {
      expect(s.floats[i]!.t, shown).toBe(t);
      expect(almostEqual(v, s.floats[i]!.f), shown).toBe(true);
    });
    hists.forEach(([t, v], i) => {
      expect(s.histograms[i]!.t, shown).toBe(t);
      expect(histogramMatches(v, s.histograms[i]!.h), shown).toBe(true);
    });
    byKey.delete(key);
  }
  for (const [key, e] of byKey) {
    expect(e.values.every((v) => v === undefined), `missing series ${key}`).toBe(true);
  }
}

const files = [
  ...readdirSync(new URL("promqltest/", conformance)).filter((f) => f.endsWith(".test")).sort().map((f) => `promqltest/${f}`),
  ...readdirSync(new URL("telo/", conformance)).filter((f) => f.endsWith(".test")).sort().map((f) => `telo/${f}`),
];

describe.each(files)("promqltest %s", (file) => {
  const fileSkip = skips.files[file.replace(/^promqltest\//, "")];
  if (fileSkip !== undefined) {
    it.skip(`skipped: ${fileSkip}`, () => {});
    return;
  }
  const commands = parseScript(readFileSync(new URL(file, conformance), "utf8"));
  let reader = new MemoryReader();
  for (const command of commands) {
    if (command.type === "load") { reader.load(command.series); continue; }
    if (command.type === "clear") { reader = new MemoryReader(); continue; }
    const ev = command.evaluation;
    const id = `${file.replace(/^promqltest\//, "")}:${ev.line}`;
    const data = reader.snapshot();
    it.skipIf(skips.promqltest[id] !== undefined)(`${id} ${ev.kind} ${ev.expr}`, async () => {
      if (ev.fail) {
        await expect((async () => {
          const tree = parsePromql(ev.expr);
          if (ev.kind === "instant") await evaluateInstant(tree, data, ev.start, OPTIONS);
          else await evaluateRange(tree, data, ev.start, ev.end, ev.step, OPTIONS);
        })()).rejects.toThrow();
        return;
      }
      const tree = parsePromql(ev.expr);
      if (ev.kind === "instant") {
        const value = await evaluateInstant(tree, data, ev.start, OPTIONS);
        if (value.type === "vector") {
          labelKeys[id] = { expr: ev.expr, labelKeys: value.samples.map((s) => Object.keys(s.labels).sort()) };
          checkLabels(tree, value.samples.map((s) => s.labels));
        }
        if (ev.scalar !== undefined) {
          expect(value.type).toBe("scalar");
          expect(almostEqual(ev.scalar, (value as { value: number }).value), `scalar ${(value as { value: number }).value}`).toBe(true);
          return;
        }
        expect(value.type, JSON.stringify(value)).toBe("vector");
        checkInstant(ev, (value as { samples: Sample[] }).samples);
      } else {
        const series = await evaluateRange(tree, data, ev.start, ev.end, ev.step, OPTIONS);
        labelKeys[id] = { expr: ev.expr, labelKeys: series.map((s) => Object.keys(s.labels).sort()) };
        checkLabels(tree, series.map((s) => s.labels));
        checkRange(ev, series);
      }
    });
  }
});

if (labelKeysOut) {
  describe("label keys", () => {
    it("are written", () => writeFileSync(labelKeysOut, JSON.stringify(labelKeys, null, 1)));
  });
}
