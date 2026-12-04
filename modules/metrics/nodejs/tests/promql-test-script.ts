/** A reader of Prometheus' `promqltest` script format, building the raw series and the evaluations it states. */

import { FloatHistogram, type CounterResetHint } from "../src/promql/native-histogram.js";
import { parsePromDuration } from "../src/promql/duration.js";
import type { RawSample, RawSeries } from "../src/promql/values.js";

export interface ExpectedSeries {
  labels: Record<string, string>;
  /** One per step; `undefined` is an omitted point. */
  values: (number | FloatHistogram | undefined)[];
}

export interface Evaluation {
  line: number;
  expr: string;
  kind: "instant" | "range";
  start: number;
  end: number;
  step: number;
  fail: boolean;
  ordered: boolean;
  scalar?: number;
  expected: ExpectedSeries[];
}

export type Command =
  | { type: "load"; series: RawSeries[] }
  | { type: "clear" }
  | { type: "eval"; evaluation: Evaluation };

function duration(text: string): number {
  if (/^-?\d+$/.test(text)) return Number(text) * 1000;
  const negative = text.startsWith("-");
  const ms = parsePromDuration(negative ? text.slice(1) : text);
  if (ms === undefined) throw new Error(`bad duration ${text}`);
  return negative ? -ms : ms;
}

function unquoteGo(text: string): string {
  if (text.startsWith("`")) return text.slice(1, -1);
  return JSON.parse(text.replace(/\\x([0-9a-fA-F]{2})/g, "\\u00$1").replace(/^'|'$/g, '"'));
}

/** `name{a="b", "c.d"="e"}` → labels, and the rest of the line. */
export function readMetric(text: string): [Record<string, string>, string] {
  const labels: Record<string, string> = {};
  let i = 0;
  const name = /^[a-zA-Z_:][a-zA-Z0-9_:]*/.exec(text);
  if (name) { labels.__name__ = name[0]; i = name[0].length; }
  if (text[i] === "{") {
    i++;
    const item = /\s*(?:([a-zA-Z_][a-zA-Z0-9_]*)|("(?:[^"\\]|\\.)*"))\s*(?:=\s*("(?:[^"\\]|\\.)*"))?\s*,?/y;
    for (;;) {
      while (text[i] === " ") i++;
      if (text[i] === "}") { i++; break; }
      item.lastIndex = i;
      const m = item.exec(text);
      if (!m || m[0].length === 0) throw new Error(`bad labels in ${text}`);
      const key = m[1] ?? unquoteGo(m[2]!);
      if (m[3] === undefined) labels.__name__ = key;
      else labels[key] = unquoteGo(m[3]);
      i = item.lastIndex;
    }
  }
  return [labels, text.slice(i).trim()];
}

function readHistogram(body: string): FloatHistogram {
  const fields = new Map<string, string>();
  const re = /(\w+):(\[[^\]]*\]|\S+)/g;
  for (const m of body.matchAll(re)) fields.set(m[1]!, m[2]!);
  const num = (k: string, d = 0) => (fields.has(k) ? goFloat(fields.get(k)!) : d);
  const list = (k: string) => (fields.get(k) ?? "[]").slice(1, -1).trim().split(/\s+/).filter(Boolean).map(goFloat);
  const h = new FloatHistogram(num("schema"), num("z_bucket_w"), num("z_bucket"), num("count"), num("sum"));
  list("buckets").forEach((v, i) => h.positive.set(num("offset") + i, v));
  list("n_buckets").forEach((v, i) => h.negative.set(num("n_offset") + i, v));
  if (fields.has("custom_values")) h.customValues = list("custom_values");
  const hint = fields.get("counter_reset_hint");
  if (hint) h.counterResetHint = hint as CounterResetHint;
  return h;
}

function goFloat(text: string): number {
  const t = text.toLowerCase();
  if (t === "inf" || t === "+inf") return Infinity;
  if (t === "-inf") return -Infinity;
  if (t === "nan") return NaN;
  return Number(text);
}

type Value = number | FloatHistogram | "stale" | undefined;

/** Expands a value sequence: `1+2x3`, `_x2`, `stale`, `{{…}}+{{…}}x2`. */
export function readValues(text: string): Value[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i]!)) { i++; continue; }
    let j = i;
    while (j < text.length && !/\s/.test(text[j]!)) {
      if (text.startsWith("{{", j)) { j = text.indexOf("}}", j) + 2; continue; }
      j++;
    }
    tokens.push(text.slice(i, j));
    i = j;
  }
  const out: Value[] = [];
  for (const token of tokens) {
    if (token === "_") { out.push(undefined); continue; }
    if (token === "stale") { out.push("stale"); continue; }
    const blanks = /^_x(\d+)$/.exec(token);
    if (blanks) { for (let k = 0; k < Number(blanks[1]); k++) out.push(undefined); continue; }
    if (token.startsWith("{{")) {
      const m = /^\{\{(.*?)\}\}(?:([+-])\{\{(.*?)\}\})?(?:x(\d+))?$/.exec(token);
      if (!m) throw new Error(`bad histogram ${token}`);
      const base = readHistogram(m[1]!);
      const times = m[4] === undefined ? 0 : Number(m[4]);
      const inc = m[3] === undefined ? undefined : readHistogram(m[3]);
      let cur = base;
      out.push(cur);
      for (let k = 0; k < times; k++) {
        cur = inc ? (m[2] === "+" ? cur.add(inc) : cur.sub(inc)) : cur.copy();
        if (inc && inc.counterResetHint !== "unknown") cur.counterResetHint = inc.counterResetHint;
        out.push(cur);
      }
      continue;
    }
    const m = /^([+-]?[^+\-x]+(?:e[+-]?\d+)?)(?:([+-][^x]+))?x(\d+)$/i.exec(token);
    if (m) {
      const base = goFloat(m[1]!);
      const inc = m[2] === undefined ? 0 : goFloat(m[2]);
      for (let k = 0; k <= Number(m[3]); k++) out.push(base + k * inc);
      continue;
    }
    out.push(goFloat(token));
  }
  return out;
}

export function parseScript(text: string): Command[] {
  const lines = text.split("\n");
  const commands: Command[] = [];
  let i = 0;
  const body = (): { line: number; text: string }[] => {
    const out: { line: number; text: string }[] = [];
    while (i < lines.length && lines[i]!.trim() !== "" && !/^(eval|load|clear)\b/.test(lines[i]!)) {
      if (!lines[i]!.trim().startsWith("#")) out.push({ line: i + 1, text: lines[i]!.trim() });
      i++;
    }
    return out;
  };
  while (i < lines.length) {
    const raw = lines[i]!;
    const line = raw.trim();
    i++;
    if (line === "" || line.startsWith("#")) continue;
    const load = /^load(_with_nhcb)?\s+(\S+)$/.exec(line);
    if (load) {
      const interval = duration(load[2]!);
      const series: RawSeries[] = body().map(({ text }) => {
        const [labels, rest] = readMetric(text);
        const samples: RawSample[] = [];
        readValues(rest).forEach((v, k) => {
          if (v === undefined) return;
          const t = k * interval;
          if (v === "stale") samples.push({ t, stale: true });
          else if (typeof v === "number") samples.push({ t, f: v });
          else samples.push({ t, h: v });
        });
        return { labels, samples };
      });
      if (load[1]) series.push(...classicToNative(series));
      commands.push({ type: "load", series });
      continue;
    }
    if (line === "clear") { commands.push({ type: "clear" }); continue; }
    const ev = /^eval(_fail|_warn|_info|_ordered)?\s+(instant|range)\s+(.*)$/.exec(line);
    if (!ev) throw new Error(`line ${i}: unknown command ${line}`);
    const evaluation: Evaluation = { line: i, expr: "", kind: ev[2] as "instant" | "range", start: 0, end: 0, step: 0, fail: ev[1] === "_fail", ordered: ev[1] === "_ordered", expected: [] };
    if (evaluation.kind === "instant") {
      const m = /^at\s+(\S+)\s+(.*)$/.exec(ev[3]!)!;
      evaluation.start = evaluation.end = duration(m[1]!);
      evaluation.expr = m[2]!;
    } else {
      const m = /^from\s+(\S+)\s+to\s+(\S+)\s+step\s+(\S+)\s+(.*)$/.exec(ev[3]!)!;
      evaluation.start = duration(m[1]!);
      evaluation.end = duration(m[2]!);
      evaluation.step = duration(m[3]!);
      evaluation.expr = m[4]!;
    }
    for (const { text } of body()) {
      if (text.startsWith("expected_fail_message") || text.startsWith("expected_fail_regexp")) { evaluation.fail = true; continue; }
      const expect = /^expect\s+(\S+)/.exec(text);
      if (expect) {
        if (expect[1] === "fail") evaluation.fail = true;
        if (expect[1] === "ordered") evaluation.ordered = true;
        continue;
      }
      if (!text.startsWith("{") && !/^[a-zA-Z_:]/.test(text.replace(/^[+-]?(inf|nan)$/i, "0"))) {
        evaluation.scalar = goFloat(text);
        continue;
      }
      if (/^[+-]?(inf|nan)$/i.test(text)) { evaluation.scalar = goFloat(text); continue; }
      const [labels, rest] = readMetric(text);
      evaluation.expected.push({
        labels,
        values: readValues(rest).map((v) => (v === "stale" ? undefined : v)),
      });
    }
    commands.push({ type: "eval", evaluation });
  }
  return commands;
}

/** `load_with_nhcb`: classic `_bucket` / `_count` / `_sum` series become one native histogram with custom buckets. */
function classicToNative(series: RawSeries[]): RawSeries[] {
  const groups = new Map<string, { labels: Record<string, string>; buckets: Map<number, RawSeries>; count?: RawSeries; sum?: RawSeries }>();
  for (const s of series) {
    const name = s.labels.__name__ ?? "";
    const m = /^(.*)_(bucket|count|sum)$/.exec(name);
    if (!m) continue;
    const { le, __name__, ...rest } = s.labels;
    void __name__;
    if (m[2] === "bucket" && le === undefined) continue;
    const labels = { ...rest, __name__: m[1]! };
    const key = JSON.stringify(Object.entries(labels).sort());
    let g = groups.get(key);
    if (!g) groups.set(key, g = { labels, buckets: new Map() });
    if (m[2] === "bucket") g.buckets.set(goFloat(le!), s);
    else if (m[2] === "count") g.count = s;
    else g.sum = s;
  }
  const out: RawSeries[] = [];
  for (const g of groups.values()) {
    if (g.buckets.size === 0) continue;
    const bounds = [...g.buckets.keys()].sort((a, b) => a - b);
    const finite = bounds.filter((b) => b !== Infinity);
    const times = new Set<number>();
    for (const s of g.buckets.values()) for (const p of s.samples) times.add(p.t);
    const samples: RawSample[] = [];
    for (const t of [...times].sort((a, b) => a - b)) {
      const at = (s?: RawSeries) => s?.samples.find((p) => p.t === t);
      if (bounds.some((b) => at(g.buckets.get(b))?.stale)) { samples.push({ t, stale: true }); continue; }
      const cumulative = bounds.map((b) => at(g.buckets.get(b))?.f);
      if (cumulative.some((v) => v === undefined)) continue;
      const h = new FloatHistogram(-53, 0, 0, 0, 0);
      h.customValues = finite;
      let prev = 0;
      cumulative.forEach((v, k) => {
        const c = v! - prev;
        prev = v!;
        if (c !== 0) h.positive.set(k, c);
      });
      const infCount = bounds.includes(Infinity) ? cumulative[cumulative.length - 1]! : prev;
      h.count = at(g.count)?.f ?? infCount;
      h.sum = at(g.sum)?.f ?? 0;
      samples.push({ t, h });
    }
    out.push({ labels: g.labels, samples });
  }
  return out;
}
