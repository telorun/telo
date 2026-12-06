/** Rendering a migration plan back into the author's YAML.
 *
 *  Edits are BYTE SPLICES computed from the parsed document's node ranges, not
 *  `Document.toString()`. That is `cli/nodejs/src/commands/upgrade.ts`'s
 *  precedent and it is load-bearing here for the same reason: re-serializing
 *  re-folds block scalars, drops quote-style hints and reflows long strings, so
 *  a one-key repair would arrive as a whole-file diff. Everything outside the
 *  spliced ranges is byte-identical to the input.
 *
 *  The document is parsed with the same `defaultCustomTags()` every other
 *  parse site uses, so a tagged scalar is a node here exactly as it is in the
 *  loader's tree. */

import { isAlias, isCollection, isMap, isPair, isScalar, isSeq, visit, type Document, type Node, type YAMLMap } from "yaml";
import { isTaggedSentinel } from "@telorun/templating";
import { renderFixReplacement, type TextEdit } from "../yaml-source-edit.js";
import type { MigrationEffect } from "./patch.js";
import type { MigrationPath } from "./types.js";

export { applyTextEdits, type TextEdit } from "../yaml-source-edit.js";

function nodeAt(doc: Document, path: MigrationPath): unknown {
  if (path.length === 0) return doc.contents;
  return doc.getIn(path as (string | number)[], true);
}

function rangeOf(node: unknown): [number, number] | undefined {
  const range = (node as { range?: unknown } | undefined)?.range;
  if (!Array.isArray(range) || typeof range[0] !== "number" || typeof range[1] !== "number") {
    return undefined;
  }
  return [range[0], range[1]];
}

/** The Pair whose key is `key` inside the map at `parent`. */
function pairAt(doc: Document, parent: MigrationPath, key: string): unknown {
  const map = nodeAt(doc, parent);
  if (!isMap(map)) return undefined;
  return map.items.find(
    (item) => isPair(item) && isScalar(item.key) && String(item.key.value) === key,
  );
}

/** Re-quote `value` in the style the author used at `original`.
 *
 *  A non-string is rendered as its YAML spelling and then handed to the shared
 *  rule, so a migration and a quick fix quote the same value identically — the
 *  rule itself is `renderFixReplacement` (`../yaml-source-edit.js`), which both
 *  this and `@telorun/ide-support` read rather than restate. */
function renderScalar(original: string, value: unknown): string | undefined {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value !== "string") return undefined;
  return renderFixReplacement(original, value);
}

/**
 * The scalar a `set-tag` with `source: hole` writes over `original`: the hole's
 * expression as a double-quoted scalar. JSON's string escapes are a subset of
 * YAML's double-quoted ones, so every character — a line break, a control
 * character — reads back as written. A block scalar's span ends in the line
 * break that closed its mapping entry, so that break is kept.
 */
function replacedScalar(original: string, expression: string): string {
  const quoted = JSON.stringify(expression);
  return /^[|>]/.test(original) ? quoted + (original.match(/\n\s*$/)?.[0] ?? "") : quoted;
}

/** Column of `offset` within its line, and the offset of that line's start. */
function lineGeometry(text: string, offset: number): { lineStart: number; indent: number } {
  const lineStart = text.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
  return { lineStart, indent: offset - lineStart };
}

/** One YAML edit per effect, or `undefined` when the effect cannot be written
 *  into this file — the same all-or-nothing rule the tree side has, so a
 *  partially applied patch never reaches disk. */
export function planTextEdits(
  doc: Document,
  text: string,
  effects: readonly MigrationEffect[],
): TextEdit[] | undefined {
  if (effects.length === 0) return [];

  // **The document is never mutated.** A patch's later effects address the node
  // by its POST-rename path, which the file does not have — so every effect is
  // resolved at the one location the patch matched, read off the first effect.
  // The tree applier and this one therefore agree without either replaying the
  // other's state.
  const first = effects[0]!;
  const docPath: MigrationPath =
    first.kind === "rename-key" ? [...first.parent, first.from] : first.path;

  // A removal supersedes every other edit at the location: `planPatch` refuses
  // anything after a `remove-entry`, and the line it deletes contains them.
  const removal = effects.find((e) => e.kind === "remove-entry");
  if (removal) return removeEntryEdit(doc, text, docPath);

  const edits: TextEdit[] = [];
  let keyEdit: TextEdit | undefined;
  // Value edits compose into ONE splice: a `set-tag` after a `set-value` must
  // emit the tag in front of the NEW scalar, not re-read the old one.
  let valueSpan: [number, number] | undefined;
  let scalarText: string | undefined;
  let tagText: string | undefined;

  for (const effect of effects) {
    switch (effect.kind) {
      case "rename-key": {
        const pair = pairAt(doc, docPath.slice(0, -1), String(docPath[docPath.length - 1]));
        if (!isPair(pair) || !isScalar(pair.key)) return undefined;
        const range = rangeOf(pair.key);
        if (!range) return undefined;
        const rendered = renderScalar(text.slice(range[0], range[1]), effect.to);
        if (rendered === undefined) return undefined;
        keyEdit = { start: range[0], end: range[1], newText: rendered };
        break;
      }
      case "set-value": {
        const range = rangeOf(nodeAt(doc, docPath));
        if (!range) return undefined;
        const rendered = renderScalar(text.slice(range[0], range[1]), effect.value);
        if (rendered === undefined) return undefined;
        valueSpan ??= range;
        scalarText = rendered;
        break;
      }
      case "set-tag": {
        const node = nodeAt(doc, docPath);
        if (!isScalar(node)) return undefined;
        const range = rangeOf(node);
        if (!range) return undefined;
        // The tag sits outside the scalar's own span, so an existing one is
        // replaced by rewriting from where it starts; a plain scalar just gains
        // a prefix.
        const existing = typeof node.tag === "string" ? node.tag : undefined;
        const tagStart = existing ? text.lastIndexOf(existing, range[0]) : -1;
        valueSpan = [tagStart >= 0 ? tagStart : range[0], range[1]];
        const original = text.slice(range[0], range[1]);
        scalarText = effect.replaces
          ? replacedScalar(original, effect.source)
          : (scalarText ?? original);
        tagText = `!${effect.tag}`;
        break;
      }
      case "insert-item": {
        const edit = insertItemEdit(doc, text, docPath, effect.index, effect.value);
        if (!edit) return undefined;
        edits.push(edit);
        break;
      }
      case "add-key": {
        const edit = addKeyEdit(doc, text, docPath, effect.key, effect.value);
        if (!edit) return undefined;
        edits.push(edit);
        break;
      }
      case "nest-key": {
        const nested = nestKeyEdits(doc, text, docPath, effect.key, effect.to, effect.into, effect.value);
        if (!nested) return undefined;
        edits.push(...nested);
        break;
      }
      case "remove-entry":
        // Handled above.
        break;
      case "remove-key": {
        const removed = removeEntryEdit(doc, text, [...docPath, effect.key]);
        if (!removed) return undefined;
        edits.push(...removed);
        break;
      }
    }
  }

  if (keyEdit) edits.push(keyEdit);
  if (valueSpan && scalarText !== undefined) {
    edits.push({
      start: valueSpan[0],
      end: valueSpan[1],
      newText: tagText ? `${tagText} ${scalarText}` : scalarText,
    });
  }
  return edits;
}

function insertItemEdit(
  doc: Document,
  text: string,
  path: MigrationPath,
  index: number,
  value: unknown,
): TextEdit | undefined {
  const seq = nodeAt(doc, path);
  // An empty sequence is written `[]` in flow style, which has no item line to
  // extend — the one insert shape this cannot render.
  if (!isSeq(seq) || seq.items.length === 0) return undefined;
  const rendered = renderScalar("", value);
  if (rendered === undefined) return undefined;

  const anchorIndex = Math.min(index, seq.items.length - 1);
  const anchor = rangeOf(seq.items[anchorIndex] as Node);
  if (!anchor) return undefined;
  const { lineStart, indent } = lineGeometry(text, anchor[0]);
  // A block sequence's item starts two columns after its `- `; a flow sequence
  // has no line of its own.
  if (text.slice(lineStart, anchor[0]).trimStart() !== "- ") return undefined;
  const line = `${" ".repeat(Math.max(0, indent - 2))}- ${rendered}\n`;

  if (index >= seq.items.length) {
    const last = rangeOf(seq.items[seq.items.length - 1] as Node);
    if (!last) return undefined;
    const lineEnd = text.indexOf("\n", last[1]);
    const at = lineEnd < 0 ? text.length : lineEnd + 1;
    return { start: at, end: at, newText: line };
  }
  return { start: lineStart, end: lineStart, newText: line };
}

/** YAML 1.2 core-schema words a plain scalar would be read as instead of text. */
const NON_TEXT_PLAIN = /^(?:true|false|null|~|[-+]?(?:\.inf|\.nan|\d[\d._]*(?:\.\d*)?(?:e[-+]?\d+)?|0x[\da-f]+|0o[0-7]+))$/i;

/** A scalar inside freshly rendered data: plain when it is a bare word that
 *  reads back as the same string, double-quoted (JSON's escapes are a subset of
 *  YAML's) otherwise — safe in both block and flow context. */
function freshScalar(value: unknown): string | undefined {
  if (value === null) return "null";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value !== "string") return undefined;
  return /^[A-Za-z_$][\w$.\/-]*$/.test(value) && !NON_TEXT_PLAIN.test(value)
    ? value
    : JSON.stringify(value);
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `value` as flow YAML: `{ a: 1, b: [x, y] }`. */
function flowValue(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const items = value.map(flowValue);
    return items.some((i) => i === undefined) ? undefined : `[${items.join(", ")}]`;
  }
  if (isMapping(value)) {
    const entries: string[] = [];
    for (const [k, v] of Object.entries(value)) {
      const key = freshScalar(k);
      const rendered = flowValue(v);
      if (key === undefined || rendered === undefined) return undefined;
      entries.push(`${key}: ${rendered}`);
    }
    return entries.length === 0 ? "{}" : `{ ${entries.join(", ")} }`;
  }
  return freshScalar(value);
}

/** The lines of a block mapping entry `key: value` at column `indent`; a
 *  sequence is written as block items, an empty collection in flow. */
function blockEntry(key: string, value: unknown, indent: number): string[] | undefined {
  const pad = " ".repeat(indent);
  const renderedKey = freshScalar(key);
  if (renderedKey === undefined) return undefined;
  const empty = Array.isArray(value) ? value.length === 0 : isMapping(value) && Object.keys(value).length === 0;
  if (empty || (!Array.isArray(value) && !isMapping(value))) {
    const rendered = flowValue(value);
    return rendered === undefined ? undefined : [`${pad}${renderedKey}: ${rendered}`];
  }
  const lines = [`${pad}${renderedKey}:`];
  if (isMapping(value)) {
    for (const [k, v] of Object.entries(value)) {
      const child = blockEntry(k, v, indent + 2);
      if (!child) return undefined;
      lines.push(...child);
    }
    return lines;
  }
  for (const item of value as unknown[]) {
    if (isMapping(item) && Object.keys(item).length > 0) {
      const entries: string[] = [];
      for (const [k, v] of Object.entries(item)) {
        const child = blockEntry(k, v, indent + 4);
        if (!child) return undefined;
        entries.push(...child);
      }
      // The first entry moves onto the dash, at the column its siblings keep.
      entries[0] = `${pad}  - ${entries[0]!.slice(indent + 4)}`;
      lines.push(...entries);
    } else {
      const rendered = flowValue(item);
      if (rendered === undefined) return undefined;
      lines.push(`${pad}  - ${rendered}`);
    }
  }
  return lines;
}

/** A new `key: value` entry in the mapping at `path`: before a flow mapping's
 *  closing brace, or as lines of its own after a block mapping's last entry,
 *  at that entry's column. A structured value is rendered fresh, in the style
 *  of the mapping it joins. */
function addKeyEdit(
  doc: Document,
  text: string,
  path: MigrationPath,
  key: string,
  value: unknown,
): TextEdit | undefined {
  const map = nodeAt(doc, path);
  if (!isMap(map)) return undefined;
  const range = rangeOf(map);
  if (!range) return undefined;
  const structured = typeof value === "object" && value !== null;
  const renderedKey = renderScalar("", key);
  if (renderedKey === undefined) return undefined;
  if (map.flow) {
    const renderedValue = structured ? flowValue(value) : renderScalar("", value);
    if (renderedValue === undefined) return undefined;
    const entry = `${renderedKey}: ${renderedValue}`;
    const close = text.lastIndexOf("}", range[1]);
    if (close < range[0]) return undefined;
    const inside = text.slice(range[0] + 1, close);
    if (inside.trim() === "") return { start: range[0] + 1, end: close, newText: ` ${entry} ` };
    const trailing = inside.length - inside.trimEnd().length;
    const at = close - trailing;
    return { start: at, end: at, newText: `, ${entry}` };
  }
  const last = map.items[map.items.length - 1];
  const first = map.items[0];
  if (!isPair(last) || !isPair(first) || !isScalar(first.key)) return undefined;
  const firstKey = rangeOf(first.key);
  const lastEnd = rangeOf(last.value as Node)?.[1] ?? rangeOf(last.key as Node)?.[1];
  if (!firstKey || lastEnd === undefined) return undefined;
  const { indent } = lineGeometry(text, firstKey[0]);
  // Only an entry that ends a line has a line to follow: a block scalar's span
  // already holds the line break, anything else is followed by one.
  const lineEnd = text[lastEnd - 1] === "\n" ? lastEnd : text.indexOf("\n", lastEnd);
  const at = lineEnd < 0 ? text.length : text[lastEnd - 1] === "\n" ? lastEnd : lineEnd + 1;
  const prefix = lineEnd < 0 ? "\n" : "";
  let lines: string[] | undefined;
  if (structured) {
    lines = blockEntry(key, value, indent);
  } else {
    const renderedValue = renderScalar("", value);
    lines = renderedValue === undefined ? undefined : [`${" ".repeat(indent)}${renderedKey}: ${renderedValue}`];
  }
  if (!lines) return undefined;
  return { start: at, end: at, newText: `${prefix}${lines.join("\n")}\n` };
}

/**
 * The entry `key` of the mapping at `path` written as `to: { <into>: <value> }`.
 * A value on the key's own line (a scalar or a flow collection) is wrapped as
 * written, `{ <into>: <its text> }`; a block value is rendered fresh one level
 * deeper, refused where it holds a comment, an anchor, an alias or a tag the
 * rendering would drop.
 */
function nestKeyEdits(
  doc: Document,
  text: string,
  path: MigrationPath,
  key: string,
  to: string,
  into: string,
  value: unknown,
): TextEdit[] | undefined {
  const pair = pairAt(doc, path, key);
  if (!isPair(pair) || !isScalar(pair.key)) return undefined;
  const keyRange = rangeOf(pair.key);
  const valueRange = rangeOf(pair.value);
  if (!keyRange || !valueRange) return undefined;
  const edits: TextEdit[] = [];
  if (to !== key) {
    const renamed = renderScalar(text.slice(keyRange[0], keyRange[1]), to);
    if (renamed === undefined) return undefined;
    edits.push({ start: keyRange[0], end: keyRange[1], newText: renamed });
  }
  const renderedInto = freshScalar(into);
  if (renderedInto === undefined) return undefined;
  const colon = text.indexOf(":", keyRange[1]);
  if (colon < 0 || text.slice(keyRange[1], colon).trim() !== "") return undefined;
  const node = pair.value as Node;
  const block = isScalar(node) ? node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED" : isCollection(node) && !node.flow;
  if (!block) {
    // The value's own text, its tag and anchor included, starts after the colon.
    const start = colon + 1 + (text.slice(colon + 1).match(/^[ \t]*/)?.[0].length ?? 0);
    if (start > valueRange[0]) return undefined;
    edits.push({ start, end: valueRange[1], newText: `{ ${renderedInto}: ${text.slice(start, valueRange[1])} }` });
    return edits;
  }
  if (!/^[ \t]*(\r?\n[ \t]*)*$/.test(text.slice(colon + 1, valueRange[0]).replace(/[|>][-+0-9]*$/, ""))) return undefined;
  let lost = holdsTag(value);
  visit(node, (_key, each) => {
    const held = each as { comment?: string | null; commentBefore?: string | null; anchor?: string; tag?: string };
    if (isAlias(each) || held.comment || held.commentBefore || held.anchor || held.tag) lost = true;
  });
  if (lost) return undefined;
  const { indent } = lineGeometry(text, keyRange[0]);
  const lines = blockEntry(into, value, indent + 2);
  if (!lines) return undefined;
  const end = valueRange[1];
  const closing = text[end - 1] === "\n" ? "\n" : "";
  edits.push({ start: colon + 1, end, newText: `\n${lines.join("\n")}${closing}` });
  return edits;
}

function holdsTag(value: unknown): boolean {
  if (isTaggedSentinel(value)) return true;
  if (Array.isArray(value)) return value.some(holdsTag);
  return isMapping(value) && Object.values(value).some(holdsTag);
}

function removeEntryEdit(
  doc: Document,
  text: string,
  path: MigrationPath,
): TextEdit[] | undefined {
  const located = locateEntry(doc, path);
  if (!located) return undefined;
  const parent = located.item ? undefined : nodeAt(doc, path.slice(0, -1));
  if (isMap(parent) && parent.flow) return removeFlowEntryEdit(doc, text, path, parent, located);
  const { lineStart } = lineGeometry(text, located.start);
  const prefix = text.slice(lineStart, located.start);
  const opensSequenceItem = /^-\s+$/.test(prefix.trimStart());

  // The entry OWNS its line — indentation for a mapping entry, indentation plus
  // `- ` for a sequence item — so removing the line is exact.
  if (located.item ? opensSequenceItem : prefix.trim() === "") {
    const lineEnd = text.indexOf("\n", located.end);
    return [{ start: lineStart, end: lineEnd < 0 ? text.length : lineEnd + 1, newText: "" }];
  }

  // A mapping entry that OPENS a sequence item shares its line with the `- `,
  // and is the overwhelmingly common shape of the one thing a migration removes
  // today: a legacy ref slot is almost always an `anyOf` branch, written
  // `- type: string` with the annotation beneath it. Deleting the line would
  // take the dash with it and fold the item into its predecessor — so the entry
  // is spliced out up to the FOLLOWING sibling's key instead, which slides onto
  // the dash at the column it already occupies. Refusing here would have made
  // the diagnostic's own advice ("run `telo migrate`") dead for the case it is
  // most often given in.
  if (!located.item && opensSequenceItem) {
    const next = nextSiblingKeyStart(doc, path);
    // Nothing to promote onto the dash: the entry is the item's only one, and
    // removing it would leave `- ` with no value.
    if (next === undefined) return undefined;
    // Only whitespace may be swallowed. A comment or anything else between the
    // two entries would be destroyed by the splice, so that stays a hand edit.
    const between = text.slice(located.end, next);
    if (!/^\s*$/.test(between) || !between.includes("\n")) return undefined;
    return [{ start: located.start, end: next, newText: "" }];
  }
  return undefined;
}

/**
 * The entry at `path` spliced out of the flow mapping holding it, with one adjacent
 * comma: the comma after it and the whitespace behind that, or — for the last entry —
 * the comma before it. A lone entry empties the braces. Refused where a comment, an
 * anchor, an alias or a tag sits inside the span, or anything but whitespace separates
 * the entry from its comma, since the splice would drop it.
 */
function removeFlowEntryEdit(
  doc: Document,
  text: string,
  path: MigrationPath,
  map: YAMLMap,
  located: { start: number; end: number },
): TextEdit[] | undefined {
  const key = String(path[path.length - 1]);
  const at = map.items.findIndex((item) => isPair(item) && isScalar(item.key) && String(item.key.value) === key);
  const pair = map.items[at];
  const mapRange = rangeOf(map);
  if (!isPair(pair) || !mapRange) return undefined;
  let lost = false;
  for (const part of [pair.key, pair.value]) {
    if (!part) continue;
    visit(part as Node, (_key, each) => {
      const held = each as { comment?: string | null; commentBefore?: string | null; anchor?: string; tag?: string };
      if (isAlias(each) || held.comment || held.commentBefore || held.anchor || held.tag) lost = true;
    });
  }
  if (lost) return undefined;
  const close = text.lastIndexOf("}", mapRange[1]);
  if (close < mapRange[0]) return undefined;
  const open = mapRange[0] + 1;

  if (map.items.length === 1) {
    const before = text.slice(open, located.start);
    const after = text.slice(located.end, close);
    if (!/^\s*$/.test(before) || !/^\s*,?\s*$/.test(after)) return undefined;
    return [{ start: open, end: close, newText: "" }];
  }
  const gap = /^\s*(,)?/.exec(text.slice(located.end, close))!;
  if (gap[1]) {
    const commaEnd = located.end + gap[0].length;
    const trailing = text.slice(commaEnd, close).match(/^\s*/)![0].length;
    return [{ start: located.start, end: commaEnd + trailing, newText: "" }];
  }
  if (!/^\s*$/.test(text.slice(located.end, close))) return undefined;
  const previous = map.items[at - 1];
  const previousEnd = isPair(previous)
    ? (rangeOf(previous.value as Node) ?? rangeOf(previous.key as Node))?.[1]
    : undefined;
  if (previousEnd === undefined) return undefined;
  if (!/^\s*,\s*$/.test(text.slice(previousEnd, located.start))) return undefined;
  return [{ start: previousEnd, end: located.end, newText: "" }];
}

/** Offset of the key of the entry FOLLOWING `path` in its own mapping, or
 *  `undefined` when `path` is the last entry (or anything is not a plain
 *  key-scalar pair). */
function nextSiblingKeyStart(doc: Document, path: MigrationPath): number | undefined {
  const map = nodeAt(doc, path.slice(0, -1));
  if (!isMap(map)) return undefined;
  const key = String(path[path.length - 1]);
  const at = map.items.findIndex(
    (item) => isPair(item) && isScalar(item.key) && String(item.key.value) === key,
  );
  if (at < 0) return undefined;
  const next = map.items[at + 1];
  if (!isPair(next) || !isScalar(next.key)) return undefined;
  return rangeOf(next.key)?.[0];
}

/** Span of a whole mapping entry (key through value) or sequence item. */
function locateEntry(
  doc: Document,
  path: MigrationPath,
): { start: number; end: number; item: boolean } | undefined {
  const last = path[path.length - 1];
  if (typeof last === "string") {
    const pair = pairAt(doc, path.slice(0, -1), last);
    if (!isPair(pair) || !isScalar(pair.key)) return undefined;
    const keyRange = rangeOf(pair.key);
    const valueRange = rangeOf(pair.value) ?? keyRange;
    if (!keyRange || !valueRange) return undefined;
    return { start: keyRange[0], end: valueRange[1], item: false };
  }
  const range = rangeOf(nodeAt(doc, path));
  if (!range) return undefined;
  return { start: range[0], end: range[1], item: true };
}
