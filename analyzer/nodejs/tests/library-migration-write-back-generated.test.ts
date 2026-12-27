import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { registerLoadedGraph } from "../src/graph-registration.js";
import { planLibraryWriteBack } from "../src/library-migrations/write-back.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * Generated pages with a fixed seed: choices, anchors, comments in every position, every scalar
 * style and rules that rename, nest, move whole nodes and set kinds. Each page must read back as
 * the value the migration produced, migrate to nothing a second time, write every comment once
 * (or name it dropped with a removed entry), and be written, never refused (an alias may be the reason).
 */
const src = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const t = files[url];
    if (t === undefined) throw new Error(`File not found: ${url}`);
    return { text: t, source: url };
  },
  resolveRelative: (b: string, r: string) => new URL(r, `file://${b}`).pathname,
});
const LIB = `kind: Telo.Library
metadata: { name: Lib }
lang: en
exports: { kinds: [Page, Element, Label, Card, Frame, Placement, Row] }
migrations:
  LIB_WRAPPER_DROPPED:
    reason: A wrapper is the element it holds.
    rules:
      - rewrite: Self.Node
        match: { type: object, required: [type, ref], properties: { kind: false, type: { const: wrapper }, style: false, when: false } }
        remove: [/type, /legacy]
        move: { /ref: "" }
      - rewrite: Self.Node
        match: { type: object, required: [type, ref, style], properties: { kind: false, type: { const: wrapper } } }
        remove: [/type, /legacy]
        move: { /ref: /element }
        set: { kind: Self.Placement }
      - rewrite: Self.Node
        match: { type: object, required: [type, ref, when], properties: { kind: false, type: { const: wrapper }, style: false } }
        remove: [/type, /legacy]
        move: { /ref: /element }
        set: { kind: Self.Placement }
  LIB_TEXT_RETYPED:
    reason: A text is a label.
    rules:
      - rewrite: Self.Node
        match: { type: object, required: [type, text], properties: { kind: false, type: { const: text } } }
        remove: [/type, /legacy]
        move: { /text: /content/value, /tint: /content/tint }
        set: { kind: Self.Label }
  LIB_CARD_RETYPED:
    reason: A card is a kind.
    rules:
      - rewrite: Self.Node
        match: { type: object, required: [type, items], properties: { kind: false, type: { const: card } } }
        remove: [/type, /legacy]
        set: { kind: Self.Card }
  LIB_ROW_COLUMNS:
    reason: A row holds cells.
    rules:
      - rewrite: Self.Node
        match: { type: object, required: [type, cols], properties: { kind: false, type: { const: row } } }
        remove: [/type, /legacy]
        move: { /cols: /cells, /title: /head/title }
        set: { kind: Self.Row }
      - rewrite: Self.Cell
        match: { type: object, required: [text] }
        move: { /text: /content/text, /width: /content/width }
        set: { content: { kind: null } }
  LIB_LABEL_LOOK_RENAMED:
    reason: A label's look is its style.
    rules:
      - { rewrite: Self.Label, match: { type: object, required: [look] }, move: { /look: /style } }
---
kind: Telo.JsonSchema
metadata: { name: Node }
schema: { x-telo-ref: { kind: Self.Element, use: dependency } }
---
kind: Telo.JsonSchema
metadata: { name: Cell }
schema: { type: object, additionalProperties: false, properties: { content: { type: object }, note: {}, data: {} } }
---
kind: Telo.Abstract
metadata: { name: Element }
extends: Telo.Operation
---
kind: Telo.Definition
metadata: { name: Label }
extends: Self.Element
schema: { type: object, additionalProperties: false, properties: { content: { type: object, properties: { value: {}, tint: {} } }, style: {}, note: {}, data: {} } }
---
kind: Telo.Definition
metadata: { name: Card }
extends: Self.Element
schema: { type: object, additionalProperties: false, properties: { items: { type: array, items: { $ref: "telo://Self/Node" } }, style: {}, note: {}, data: {} } }
---
kind: Telo.Definition
metadata: { name: Row }
extends: Self.Element
schema: { type: object, additionalProperties: false, properties: { cells: { type: array, items: { $ref: "telo://Self/Cell" } }, head: {}, note: {}, data: {} } }
---
kind: Telo.Definition
metadata: { name: Placement }
extends: Self.Element
schema: { type: object, additionalProperties: false, properties: { element: { $ref: "telo://Self/Node" }, style: {}, when: {}, note: {}, data: {} } }
---
kind: Telo.Definition
metadata: { name: Frame }
extends: Self.Element
schema: { type: object, additionalProperties: false, properties: { body: { $ref: "telo://Self/Node" }, note: {}, data: {} } }
---
kind: Telo.Definition
metadata: { name: Page }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: { children: { type: array, items: { $ref: "telo://Self/Node" } }, note: {}, data: {} } }
`;
const header = `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { L: ../lib/telo.yaml }
targets: []
variables: { flag: { env: FLAG, type: boolean, default: false } }
---
`;
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
type V = ({ map: [string, V][] } | { list: V[] } | { s: string }) & { tag?: string };
function gen(seed: number, E: Record<string, boolean>) {
  const r = rng(seed); const p = (x: number) => r() < x; const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]!;
  let nc = 0; const onRemoved = new Set<string>(); const all: string[] = [];
  const cm = (removed: boolean) => { const c = `#c${nc++}${pick(["", " why", " it's", ' a "b" { x'])}`; all.push(c); if (removed) onRemoved.add(c); return c; };
  const density = E.NOC ? 0 : pick([0, 0.1, 0.25, 0.5]); const blank = pick([0, 0, 0.1, 0.3]); const flowP = E.NOFLOW ? 0 : pick([0, 0.15, 0.4]);
  const scal = pick([true, true, false]);
  const S = (): V => ({ s: "" });
  const data = (d: number): V => d <= 0 || p(0.5) ? S() : p(0.5) ? { map: Array.from({ length: 1 + Math.floor(r() * 3) }, (_, i) => [pick(["a", "b", "x y", "1", "true", "a/b"]) + i, data(d - 1)] as [string, V]) } : { list: Array.from({ length: 1 + Math.floor(r() * 3) }, () => data(d - 1)) };
  const extras = (m: [string, V][]) => { if (p(0.2)) m.push(["note", S()]); if (p(0.12)) m.push(["data", data(2)]); return m; };
  const legacy = (m: [string, V][]) => { if (p(0.15)) m.push(["legacy", p(0.5) ? S() : data(1)]); return m; };
  const shuffle = (m: [string, V][]) => { if (p(0.5)) for (let i = m.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [m[i], m[j]] = [m[j]!, m[i]!]; } return { map: m } as V; };
  const lit = (s: string): V => ({ s: "=" + s });
  let na = 0;
  let made: string[] = [];
  const node = (d: number): V => { const n = node0(d);
    if (E.TAGS && d > 0 && p(0.15)) return { map: [["if", { s: "=" + "!cel \"variables.flag\"" }], ["then", n], ["else", node0(d - 1)]], tag: "!if" };
    if (E.ANCH && made.length > 0 && p(0.1)) return { s: `=*${pick(made)}` };
    if (E.ANCH && p(0.15)) { made.push(`n${na}`); return { ...n, tag: `&n${na++}` } as V; } return n; };
  const node0 = (d: number): V => {
    const k = d <= 0 ? pick(["text", "label"]) : pick(["text", "label", "card", "wrapper", "wrapper", "swrap", "wwrap", "row", "kcard", "frame", "placement", "krow"]);
    const kids = (n = 3) => ({ list: Array.from({ length: 1 + Math.floor(r() * n) }, () => node(d - 1)) }) as V;
    const cell = (): V => shuffle(extras(p(0.8) ? [["text", S()], ...(p(0.4) ? [["width", S()] as [string, V]] : [])] : [["content", { map: [["text", S()]] }]]));
    switch (k) {
      case "text": return shuffle(legacy(extras([["type", lit("text")], ["text", S()], ...(p(0.3) ? [["tint", S()] as [string, V]] : [])])));
      case "label": return shuffle(extras([["kind", lit("L.Label")], ...(p(0.5) ? [["content", { map: [["value", S()]] }] as [string, V]] : []), ...(p(0.5) ? [["look", S()] as [string, V]] : [])]));
      case "card": return shuffle(legacy(extras([["type", lit("card")], ["items", kids()]])));
      case "wrapper": return shuffle(legacy([["type", lit("wrapper")], ["ref", node(d - 1)]]));
      case "swrap": return shuffle(legacy(extras([["type", lit("wrapper")], ["ref", node(d - 1)], ["style", S()]])));
      case "wwrap": return shuffle(legacy(extras([["type", lit("wrapper")], ["ref", node(d - 1)], ["when", S()]])));
      case "row": return shuffle(legacy(extras([["type", lit("row")], ["cols", { list: Array.from({ length: 1 + Math.floor(r() * 3) }, cell) }], ...(p(0.4) ? [["title", S()] as [string, V]] : [])])));
      case "krow": return shuffle(extras([["kind", lit("L.Row")], ["cells", { list: Array.from({ length: 1 + Math.floor(r() * 3) }, cell) }]]));
      case "kcard": return shuffle(extras([["kind", lit("L.Card")], ["items", kids()]]));
      case "frame": return shuffle(extras([["kind", lit("L.Frame")], ["body", node(d - 1)]]));
      default: return shuffle(extras([["kind", lit("L.Placement")], ["element", node(d - 1)], ["style", S()]]));
    }
  };
  const REMOVED = new Set(["type", "legacy"]);
  const flowScalar = () => pick(["plain", "7", "1.50", "true", "null", '"a b"', "'it''s'", '"x # y"', "a-b", '!cel "row.a"', '!cel "row.a == \'x\'"', '!interpolate "h ${{ row.b }}"', '!literal "${{ x }}"', '""', '"1"', '"a\\nb"', "x#y", "2026-01-02", "0x10", "~", '"\\u00e9"', "żółw", '"{ a: 1 }"']);
  const key = (k: string) => /^[A-Za-z_]\w*$/.test(k) && !/^(true|false)/.test(k) ? (p(0.04) ? `"${k}"` : k) : `"${k}"`;
  // flow single or multi line
  const flow = (v: V, ind: number, removed: boolean): string => {
    if ("s" in v) return v.s.startsWith("=") ? v.s.slice(1) : flowScalar();
    const multi = !E.ONELINE && p(0.3);
    const ent = "map" in v ? v.map.map(([k, x]) => [`${key(k)}: `, x, removed || REMOVED.has(k) && !inData] as [string, V, boolean]) : v.list.map((x) => ["", x, removed] as [string, V, boolean]);
    const [o, c] = "map" in v ? [(v.tag ? v.tag + " " : "") + "{", "}"] : ["[", "]"];
    if (!multi) return `${o}${"map" in v ? " " : ""}${ent.map(([k, x, rm]) => k + flow(x, ind, rm)).join(", ")}${"map" in v ? " " : ""}${c}`;
    const pad = " ".repeat(ind + 2); let out = o + "\n";
    ent.forEach(([k, x, rm], i) => {
      if (p(density)) out += `${pad}${cm(rm)}\n`;
      out += `${pad}${k}${flow(x, ind + 2, rm)}${i < ent.length - 1 || p(0.5) ? "," : ""}`;
      if (p(density)) out += ` ${cm(rm)}`;
      out += "\n";
    });
    if (p(density * 0.5)) out += `${pad}${cm(removed)}\n`;
    return out + " ".repeat(ind + (p(0.5) ? 1 : 2)) + c;
  };
  let inData = false;
  const lines: string[] = [];
  const blanks = () => { while (p(blank)) lines.push(p(0.1) ? "  " : ""); };
  // Emit a value after "key:" or "-" : returns what goes on the line, pushing following lines.
  const value = (v: V, ind: number, removed: boolean, parentInd: number, isItem: boolean) => {
    const at = lines.length - 1;
    if ("s" in v) {
      if (v.s.startsWith("=")) { lines[at] += ` ${v.s.slice(1)}`; if (p(density)) lines[at] += ` ${cm(removed)}`; return; }
      if (scal && p(0.45)) {
        const pd = " ".repeat(parentInd + pick([2, 2, 4, 1]));
        const style = pick(E.NOKEEP ? ["|", "|-", ">", ">-", "|2", "!cel |", "!cel |-", "!interpolate |", "plain2", "dq2", "sq2", "celdq2"] : ["|", "|-", "|+", ">", ">-", ">+", "|2", "!cel |", "!cel |-", "!interpolate |", "plain2", "dq2", "sq2", "celdq2"]);
        const hc = /^[|>!]/.test(style) && p(density * 0.7) ? ` ${cm(removed)}` : "";
        if (/^[|>!]/.test(style)) {
          const pi = style === "|2" ? " ".repeat(parentInd + 2) : pd;
          lines[at] += ` ${style}${hc}`;
          if (style.startsWith("!interp")) lines.push(`${pi}hello \${{ row.a }}`, `${pi}more`);
          else if (style.startsWith("!cel")) lines.push(`${pi}row.a == 'x'`, `${pi}  ? row.b : row.c`);
          else { if (style === "|2") lines.push(`${pi}  two`); lines.push(`${pi}one # not a comment`); if (p(0.3)) lines.push(`${pi}\ttab`); if (p(0.3)) lines.push(""); if (p(0.4)) lines.push(`${pi}  deeper`); lines.push(`${pi}last`); }
          if (p(0.35)) for (let i = 0; i < 1 + Math.floor(r() * 2); i++) lines.push("");
          return;
        }
        if (style === "plain2") { lines[at] += " first line"; lines.push(`${pd}second line`); }
        if (style === "dq2") { lines[at] += ' "first line'; lines.push(`${pd}second \\"line"`); }
        if (style === "sq2") { lines[at] += " 'first line"; lines.push(`${pd}second ''line'`); }
        if (style === "celdq2") { lines[at] += ` !cel "row.a == ''`; lines.push(`${pd}? row.b : row.c"`); }
        if (p(density)) lines[lines.length - 1] += ` ${cm(removed)}`;
        return;
      }
      lines[at] += ` ${flowScalar()}`; if (p(density)) lines[at] += ` ${cm(removed)}`; return;
    }
    if (p(flowP)) { const f = flow(v, parentInd, removed).split("\n"); lines[at] += ` ${f[0]}`; lines.push(...f.slice(1)); if (p(density)) lines[lines.length - 1] += ` ${cm(removed)}`; return; }
    block(v, ind, removed, isItem);
  };
  const block = (v: V, ind: number, removed: boolean, item: boolean) => {
    const pad = " ".repeat(ind);
    if ("map" in v) {
      v.map.forEach(([k, x], i) => {
        const wasData = inData; if (k === "data" || k === "legacy") inData = true;
        const rm = removed || (!wasData && REMOVED.has(k));
        if (i === 0 && item) lines[lines.length - 1] += `${key(k)}:`;
        else { blanks(); while (p(density)) { lines.push(`${pad}${cm(rm)}`); blanks(); } lines.push(`${pad}${key(k)}:`); }
        const isBlock = "map" in x || "list" in x;
        const save = lines.length;
        const listCompact = !E.NOCOMPACT && "list" in x && p(0.25);
        const f = "map" in x || "list" in x;
        if (f && !p(flowP)) { if (x.tag) lines[lines.length - 1] += ` ${x.tag}`; if (p(density * 0.7)) lines[lines.length - 1] += ` ${cm(rm)}`; block(x, listCompact ? ind : ind + pick([2, 2, 2, 4]), rm, false); }
        else if (f) { const g = flow(x, ind, rm).split("\n"); lines[lines.length - 1] += ` ${g[0]}`; lines.push(...g.slice(1)); if (p(density)) lines[lines.length - 1] += ` ${cm(rm)}`; }
        else value(x, ind + 2, rm, ind, false);
        inData = wasData;
      });
    } else {
      v.list.forEach((x) => {
        blanks(); while (p(density * 0.8)) { lines.push(`${pad}${cm(removed)}`); blanks(); }
        if ("s" in x) { lines.push(`${pad}-`); value(x, ind + 2, removed, ind, true); return; }
        if (p(flowP)) { const g = flow(x, ind, removed).split("\n"); lines.push(`${pad}- ${g[0]}`, ...g.slice(1)); if (p(density)) lines[lines.length - 1] += ` ${cm(removed)}`; return; }
        if ("map" in x && !x.tag && !p(0.12)) { const w = pick([1, 1, 1, 3]); lines.push(`${pad}-${" ".repeat(w)}`); block(x, ind + 1 + w, removed, true); }
        else { lines.push(`${pad}-${x.tag ? " " + x.tag : ""}`); if (p(density)) lines[lines.length - 1] += ` ${cm(removed)}`; block(x, ind + 2, removed, false); }
      });
    }
  };
  const docs = 1 + Math.floor(r() * 2);
  for (let i = 0; i < docs; i++) {
    if (i) lines.push("---");
    made = [];
    if (p(density)) lines.push(cm(false));
    if (p(0.75)) { lines.push("kind: L.Page", `metadata: { name: home${i} }`, "children:"); block({ list: Array.from({ length: 1 + Math.floor(r() * 3) }, () => node(1 + Math.floor(r() * 4))) }, pick([0, 2, 2]), false, false); }
    else { lines.push("kind: L.Frame", `metadata: { name: home${i} }`, "body:"); { const root = node(1 + Math.floor(r() * 4)); block("s" in root ? node0(2) : root, 2, false, false); } }
    if (p(density)) lines.push(cm(false));
  }
  let text = lines.join("\n") + (p(0.9) ? "\n" : "");
  if (p(0.1)) text = text.replace(/\n/g, "\r\n");
  return { text, all, onRemoved };
}

const load = (t: string) => new Loader([src({ "/lib/telo.yaml": LIB, "/app/telo.yaml": t })]).loadGraph("/app/telo.yaml", { desugarImports: true, migrate: true });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const canon = (v: any): any => Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : typeof v === "bigint" ? `${v}n` : v;

/** The first property a generated page breaks, or undefined. */
async function broken(seed: number, options: Record<string, boolean>): Promise<string | undefined> {
  const { text: page, all, onRemoved } = gen(seed, options);
  const source = header + page;
  const graph = await load(source);
  if (graph.parseDiagnostics?.length || graph.entry.owner.parseErrors?.length) return undefined;
  registerLoadedGraph(graph, new AnalysisRegistry());
  const outcome = graph.libraryMigrations;
  const record = outcome?.records.get(graph.rootSource);
  if (!outcome || !record) return undefined;
  if (outcome.findings.some((f) => f.code === "MIGRATION_FAILED")) return "the migration failed";
  const root = graph.modules.get(graph.rootSource)!;
  const result = planLibraryWriteBack({ record, files: [root.owner, ...root.partials], originals: outcome.originals, findings: outcome.findings, handOvers: outcome.handOvers });
  // A page whose anchors are read by aliases may be refused with a reason that names the alias; no other page may be.
  const aliased = /\*n\d/.test(page);
  if (result.unwritable.length > 0 && !(aliased && result.unwritable.every((u) => /alias|\*n\d|read back/.test(u.reason)))) {
    return `refused: ${result.unwritable.map((u) => u.reason).join(" | ")}`;
  }
  if (result.unwritable.length > 0) return undefined;
  let text = source;
  for (const e of [...(result.edits.get(root.owner.source) ?? [])].sort((a, b) => b.start - a.start)) text = text.slice(0, e.start) + e.newText + text.slice(e.end);
  const out = text.slice(header.length);
  const again = await load(text);
  registerLoadedGraph(again, new AnalysisRegistry());
  if (JSON.stringify(canon(again.entry.owner.manifests)) !== JSON.stringify(canon(graph.entry.owner.manifests))) return `does not read back\n${out}`;
  if ((again.libraryMigrations?.records.size ?? 0) !== 0) return `a second run finds more\n${out}`;
  const dropped = result.droppedComments.map((c) => c.text.trimEnd());
  for (const c of all) {
    const id = c.split(" ")[0]!;
    const written = out.split(id).filter((x, i) => i > 0 && !/^\d/.test(x)).length;
    const named = dropped.filter((x) => x === c).length;
    if (written > 1) return `${c} is written twice\n${out}`;
    if (written === 0 && named === 0) return `${c} is lost without being named\n${out}`;
    if (written === 1 && named > 0) return `${c} is written and named dropped\n${out}`;
    if (named > 0 && !onRemoved.has(c)) return `${c} is dropped though its entry stays\n${out}`;
  }
  if (/\r\n/.test(page) && /[^\r]\n/.test(out)) return `mixed line endings\n${out}`;
  return undefined;
}

describe("library migration write-back over generated pages", () => {
  for (const [name, options, seeds] of [
    ["plain", {}, [1, 2, 3]],
    ["with choices and anchors", { TAGS: true, ANCH: true }, [1, 2, 3, 4]],
    ["without flow collections", { TAGS: true, ANCH: true, NOFLOW: true }, [5]],
  ] as [string, Record<string, boolean>, number[]][]) {
    for (const seed of seeds) {
      it(`${name}, seed ${seed}: 60 pages`, async () => {
        for (let page = 0; page < 60; page++) {
          const failure = await broken(seed * 1000 + page, options);
          if (failure) throw new Error(`page ${seed * 1000 + page}: ${failure}`);
        }
      }, 120_000);
    }
  }
});
