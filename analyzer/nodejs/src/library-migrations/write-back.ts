/**
 * Write-back of the library migration stage: the edit record of one module
 * rendered into byte splices of the author's own files.
 *
 * A converged node replaces the span of the node it was anchored at. A changed
 * map or list is written against the text of the node it is a copy of (its
 * `origin`), at any depth: an entry or item that is unchanged keeps its original
 * text byte for byte, a changed one is written where it stood, a key written in
 * place of a removed one stands where that stood, and the comments above and
 * after an entry go with it. Content that moved is copied from where it was.
 * Only what has no counterpart in the old text is rendered fresh; a comment is
 * lost, and reported, only when what it stands on is removed; blank lines and the
 * file's line endings are kept. An anchor on carried text is written again and an
 * alias that stood for a node stays one; a rewrite that would change what an alias
 * elsewhere reads is not written, nor is any node of a hand-over group with an
 * unwritable member: the group is written whole or not at all.
 *
 * Browser-safe: no Node built-ins.
 */
import { isAlias, isMap, isNode, isScalar, isSeq, Lexer, parseAllDocuments, visit, type Node, type Scalar, type YAMLMap, type YAMLSeq } from "yaml";
import type { LoadedFile } from "../loaded-types.js";
import { EXPANSION_MARKER, isTaggedSentinel } from "@telorun/templating";
import { parseYamlText } from "../parse-loaded-file.js";
import { isPlainSafe, type TextEdit } from "../yaml-source-edit.js";
import {
  migrationRecordMismatches,
  type MigrationRecordNode,
  type MigrationTreePointer,
  type ModuleMigrationRecord,
} from "./edit-record.js";
import type { LibraryHandOver, LibraryMigrationFinding } from "./stage.js";

type Path = readonly (string | number)[];
type Style = "block" | "flow";

export interface LibraryWriteBackInput {
  readonly record: ModuleMigrationRecord;
  /** The module's own files: the owner and its partials. */
  readonly files: readonly LoadedFile[];
  /** Each copied file's documents as they were before the stage. */
  readonly originals: ReadonlyMap<string, readonly unknown[]>;
  readonly findings: readonly LibraryMigrationFinding[];
  readonly handOvers: readonly LibraryHandOver[];
  /** How a file is named in a reason; defaults to its source. */
  readonly fileLabel?: (source: string) => string;
  /** Files whose nodes wait on something else, by source, each with the reason. */
  readonly blockedFiles?: ReadonlyMap<string, string>;
}

/** One migration's rewrite of one written node. */
export interface LibraryRewriteReport {
  readonly migration: string;
  /** The module declaring the migration. */
  readonly module: string;
  readonly source: string;
  /** The node, as a JSON Pointer. */
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

/** A node the command leaves as written, and why. */
export interface LibraryUnwritableReport {
  readonly migration: string;
  readonly module: string;
  readonly source: string;
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly reason: string;
}

export interface LibraryDroppedComment {
  readonly source: string;
  readonly line: number;
  readonly column: number;
  readonly text: string;
  /** The migration of the node whose rewrite loses it. */
  readonly migration: string;
}

export interface LibraryWriteBack {
  /** Splices by file source; empty for a file with nothing to write. */
  readonly edits: ReadonlyMap<string, readonly TextEdit[]>;
  readonly rewrites: readonly LibraryRewriteReport[];
  readonly unwritable: readonly LibraryUnwritableReport[];
  readonly droppedComments: readonly LibraryDroppedComment[];
}

const pointerOf = (path: Path): string => (path.length === 0 ? "/" : `/${path.map((s) => String(s).replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`);

const samePath = (a: Path, b: Path): boolean => a.length === b.length && a.every((s, i) => String(s) === String(b[i]));
const startsWith = (path: Path, prefix: Path): boolean => prefix.length <= path.length && prefix.every((s, i) => String(s) === String(path[i]));

const newlineCache = new Map<string, number[]>();

/** The offsets of every newline of `text`, read once per text. */
function newlinesOf(text: string): number[] {
  let known = newlineCache.get(text);
  if (!known) {
    known = [];
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) known.push(i);
    if (newlineCache.size > 8) newlineCache.clear();
    newlineCache.set(text, known);
  }
  return known;
}

function lineColumn(text: string, offset: number): { line: number; column: number } {
  const newlines = newlinesOf(text);
  let low = 0;
  let high = newlines.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (newlines[mid]! < offset) low = mid + 1;
    else high = mid;
  }
  return { line: low + 1, column: offset - (low > 0 ? newlines[low - 1]! : -1) };
}

/** Where the line holding `offset` ends, before its `\r\n` or `\n`. */
const lineEndOf = (text: string, offset: number): number => {
  const i = text.indexOf("\n", offset);
  if (i === -1) return text.length;
  return i > 0 && text[i - 1] === "\r" ? i - 1 : i;
};

/** Where the line after the one holding `offset` starts. */
const nextLineStart = (text: string, offset: number): number => {
  const i = text.indexOf("\n", offset);
  return i === -1 ? text.length : i + 1;
};

function trimEndFrom(text: string, start: number, end: number): number {
  let e = Math.min(end, text.length);
  while (e > start && /\s/.test(text[e - 1]!)) e--;
  return e;
}

/** Where a node's tag and anchor begin, or its own start without them. */
function propsStart(text: string, node: Node): number {
  const own = (node as { range?: [number, number, number] | null }).range?.[0] ?? 0;
  const tagged = (node as { tag?: string }).tag || (node as { anchor?: string }).anchor;
  if (!tagged) return own;
  let start = own;
  for (;;) {
    let p = start;
    while (p > 0 && text[p - 1] === " ") p--;
    if (p === start) break;
    let t = p;
    while (t > 0 && !/[\s[{,]/.test(text[t - 1]!)) t--;
    if (t < p && (text[t] === "!" || text[t] === "&")) start = t;
    else break;
  }
  return start;
}

/**
 * Where the dash of a block list item stands: on the item's own line, or above
 * it when the dash is alone on its line (blank and comment lines, and a comment
 * after the dash, may lie between). The item's own start when no dash is found.
 */
function dashOf(text: string, item: Node): number {
  const start = propsStart(text, item);
  let at = start;
  while (at > 0 && (text[at - 1] === " " || text[at - 1] === "\t")) at--;
  if (text[at - 1] === "-") return at - 1;
  let lineStart = lineStartOf(text, at);
  while (lineStart > 0) {
    lineStart = lineStartOf(text, lineStart - 1);
    const line = text.slice(lineStart, text.indexOf("\n", lineStart) === -1 ? text.length : text.indexOf("\n", lineStart)).replace(/\r$/, "");
    const dash = /^([ \t]*)-(?:[ \t]+[!&][^\s#]*)*[ \t]*(#.*)?$/.exec(line);
    if (dash) return lineStart + dash[1]!.length;
    const trimmed = line.trim();
    if (trimmed !== "" && !trimmed.startsWith("#")) break;
  }
  return start;
}

/** Where an entry's value ends: through the blank lines a block scalar keeping them (`|+`) owns, which are its content. */
function entryEnd(text: string, node: Node): number {
  const range = (node as { range?: [number, number, number] | null }).range;
  if (!range || !endsKeeping(text, node)) return valueEnd(text, node);
  let end = range[1];
  if (text[end - 1] === "\n") end--;
  if (text[end - 1] === "\r") end--;
  return Math.max(end, valueEnd(text, node));
}

function valueEnd(text: string, node: Node): number {
  const range = (node as { range?: [number, number, number] | null }).range;
  if (!range) return 0;
  return trimEndFrom(text, range[0], range[1]);
}

/** The node at `path` of a document's AST. */
function astAt(file: LoadedFile, document: number, path: Path): Node | undefined {
  let at: unknown = file.documents[document]?.contents;
  for (const segment of path) {
    if (isMap(at)) at = at.items.find((p) => isScalar(p.key) && String(p.key.value) === String(segment))?.value;
    else if (isSeq(at)) at = at.items[Number(segment)];
    else return undefined;
    if (at === null || at === undefined) return undefined;
  }
  return isNode(at) ? (at as Node) : undefined;
}

function treeAt(documents: readonly unknown[] | undefined, document: number, path: Path): { found: boolean; value?: unknown } {
  let at: unknown = documents?.[document];
  for (const segment of path) {
    if (at === null || typeof at !== "object" || !(segment in (at as object))) return { found: false };
    at = (at as Record<string | number, unknown>)[segment];
  }
  return { found: true, value: at };
}

const isCollection = (node: unknown): node is YAMLMap | YAMLSeq => isMap(node) || isSeq(node);
const isFlow = (node: YAMLMap | YAMLSeq): boolean => node.flow === true;

/** An anchor a document defines and every alias that reads it. */
interface AnchorUse {
  readonly name: string;
  readonly path: Path;
  /** Where the anchor's `&name`, or the alias, starts and ends. */
  readonly start: number;
  readonly end: number;
}

interface DocumentAnchors {
  readonly defs: Map<string, AnchorUse>;
  readonly uses: AnchorUse[];
}

/** Where a node's anchor (`&name`) starts: the last `&name` before its content. */
function anchorStart(text: string, node: Node, name: string): number {
  const range = (node as { range?: [number, number, number] | null }).range;
  const from = range ? range[0] : 0;
  const at = text.lastIndexOf(`&${name}`, from);
  return at === -1 ? from : at;
}

/** The name of the first alias on `path`, which the value's own text lies behind. */
function aliasOnPath(file: LoadedFile, document: number, path: Path): string | undefined {
  let at: unknown = file.documents[document]?.contents;
  for (const segment of path) {
    if (isAlias(at)) return at.source;
    if (isMap(at)) at = at.items.find((p) => isScalar(p.key) && String(p.key.value) === String(segment))?.value;
    else if (isSeq(at)) at = at.items[Number(segment)];
    else return undefined;
  }
  return isAlias(at) ? at.source : undefined;
}

/** The anchors and aliases of one document, with their paths, in one walk. */
function anchorsOf(file: LoadedFile, document: number): DocumentAnchors {
  const out: DocumentAnchors = { defs: new Map(), uses: [] };
  const walk = (node: unknown, path: Path): void => {
    if (isAlias(node)) {
      if (node.range) out.uses.push({ name: node.source, path, start: node.range[0], end: node.range[1] });
      return;
    }
    if (!isNode(node)) return;
    const name = (node as { anchor?: string }).anchor;
    if (name && !out.defs.has(name)) {
      const start = anchorStart(file.text, node as Node, name);
      out.defs.set(name, { name, path, start, end: start + 1 + name.length });
    }
    if (isMap(node)) {
      for (const pair of node.items) if (isScalar(pair.key)) walk(pair.value, [...path, String(pair.key.value)]);
    } else if (isSeq(node)) node.items.forEach((item, i) => walk(item, [...path, i]));
  };
  walk(file.documents[document]?.contents, []);
  return out;
}

interface Extent {
  readonly start: number;
  readonly end: number;
  /** Where the entry's own text ends, before a trailing comment. */
  readonly ownEnd: number;
  /** Whether the text starts at a line's start. */
  readonly lineStart: boolean;
}

const entryCache = new WeakMap<object, ({ start: number; end: number } | undefined)[]>();

/** Each entry's own span in a collection, read once per collection. */
function entriesOf(text: string, collection: YAMLMap | YAMLSeq): ({ start: number; end: number } | undefined)[] {
  const known = entryCache.get(collection);
  if (known) return known;
  const entries = (collection.items as unknown[]).map((item): { start: number; end: number } | undefined => {
    let node: Node | null | undefined;
    let start: number;
    if (isMap(collection)) {
      const pair = item as { key: Node; value: Node | null };
      const key = pair.key as Scalar;
      if (!key?.range) return undefined;
      start = key.range[0];
      node = pair.value;
      const keyEnd = key.range[1];
      let end: number;
      if (node && isNode(node) && (node as Node).range && ((node as Node).range![1] > (node as Node).range![0] || (node as { tag?: string }).tag)) {
        end = entryEnd(text, node);
      } else {
        const colon = text.indexOf(":", keyEnd);
        end = colon === -1 ? keyEnd : colon + 1;
      }
      return { start, end };
    }
    node = item as Node | null;
    if (!node || !isNode(node) || !node.range) return undefined;
    if (collection.flow) return { start: propsStart(text, node), end: valueEnd(text, node) };
    return { start: dashOf(text, node), end: entryEnd(text, node) };
  });
  entryCache.set(collection, entries);
  return entries;
}

const lineStartOf = (text: string, offset: number): number => (offset <= 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1);

/** `begin`, a line's start, moved up over the comment and blank lines directly above it. */
function withCommentsAbove(text: string, begin: number): number {
  while (begin > 0) {
    const above = lineStartOf(text, begin - 1);
    const line = text.slice(above, begin - 1).trim();
    if (line !== "" && !line.startsWith("#")) break;
    begin = above;
  }
  return begin;
}

/**
 * The original text of entry `index` of a collection: the lines after the
 * previous entry through this entry and its trailing comment. The first entry
 * starts at its key, or with `pull` at the line holding it and the comment
 * lines directly above.
 */
function extentOf(text: string, collection: YAMLMap | YAMLSeq, index: number, pull = false): Extent | undefined {
  const own = entriesOf(text, collection)[index];
  if (!own) return undefined;
  const withComment = (end: number): number => {
    let p = end;
    while (text[p] === " " || text[p] === "\t") p++;
    return text[p] === "#" ? lineEndOf(text, p) : end;
  };
  if (collection.flow) return { start: own.start, end: own.end, ownEnd: own.end, lineStart: false };
  const end = withComment(own.end);
  if (index === 0) {
    if (pull) {
      const ls = lineStartOf(text, own.start);
      if (/^[ \t]*$/.test(text.slice(ls, own.start))) {
        const begin = withCommentsAbove(text, ls);
        // A comment on the dash line of the item holding the map is the map's first comment.
        const above = begin > 0 ? lineStartOf(text, begin - 1) : -1;
        const onDash = above >= 0 ? /^[ \t]*-(?:[ \t]+[!&][^\s#]*)*[ \t]*(#)/.exec(text.slice(above, begin)) : null;
        return { start: onDash ? above + onDash[0].length - 1 : begin, end, ownEnd: own.end, lineStart: true };
      }
    }
    return { start: own.start, end, ownEnd: own.end, lineStart: false };
  }
  const previous = entriesOf(text, collection)[index - 1];
  if (!previous) return undefined;
  return { start: nextLineStart(text, withComment(previous.end)), end, ownEnd: own.end, lineStart: true };
}

/**
 * What an entry carries: the comment and blank lines above it, as written, and the
 * comment after its text. `base` is the column of the collection holding it, which
 * a comment's indentation is read against.
 */
function commentsOfExtent(text: string, extent: Extent, base: number): { above: Comment[]; trailing?: Comment } {
  const above: Comment[] = [];
  if (extent.lineStart) {
    let at = extent.start;
    while (at < extent.ownEnd) {
      const lineEnd = lineEndOf(text, at);
      const line = text.slice(at, lineEnd);
      const body = line.trim();
      if (body !== "" && !body.startsWith("#")) break;
      above.push({ text: body, start: at, end: lineEnd, indent: line.length - line.trimStart().length, base });
      at = nextLineStart(text, at);
    }
  }
  const tail = text.slice(extent.ownEnd, extent.end);
  const hash = tail.indexOf("#");
  const trailing = hash >= 0 && tail.slice(0, hash).trim() === "" ? { text: tail.slice(hash).trim(), start: extent.ownEnd + hash, end: extent.end, indent: 0, base: 0 } : undefined;
  return trailing ? { above, trailing } : { above };
}

/** The comment after `key:` on its line when the value starts on a later one. */
function headerCommentOf(text: string, map: YAMLMap, index: number): Comment | undefined {
  const pair = map.items[index] as { key: Node; value: Node | null } | undefined;
  const key = pair?.key as Scalar | undefined;
  if (!key?.range) return undefined;
  const colon = text.indexOf(":", key.range[1]);
  if (colon < 0) return undefined;
  const lineEnd = lineEndOf(text, colon);
  const rest = text.slice(colon + 1, lineEnd);
  const hash = rest.indexOf("#");
  if (hash < 0 || !rest.slice(0, hash).split(/\s+/).every((prop) => prop === "" || /^[!&]/.test(prop))) return undefined;
  const start = colon + 1 + hash;
  return { text: rest.slice(hash).trim(), start, end: start + rest.slice(hash).trimEnd().length, indent: 0, base: 0 };
}

const BARE_KEY = /^[A-Za-z_][\w.-]*$/;
const PLAIN_AMBIGUOUS = /^(true|false|null|~|yes|no|on|off|[-+]?(\.?\d|\.inf|\.nan).*)$/i;

function scalarText(value: string | number | boolean | bigint | null): string {
  if (value === null) return "null";
  if (typeof value === "string") {
    return isPlainSafe(value) && !PLAIN_AMBIGUOUS.test(value) && !/^[=<>|]/.test(value) && value !== "<<" ? value : JSON.stringify(value);
  }
  return String(value);
}

const keyText = (key: string): string => (BARE_KEY.test(key) && !PLAIN_AMBIGUOUS.test(key) && key !== "<<" ? key : isPlainSafe(key) && !PLAIN_AMBIGUOUS.test(key) && !/^[=<>|]/.test(key) ? key : JSON.stringify(key));

const pad = (n: number): string => " ".repeat(n);

/** `comment` as a line of a collection at `column`: its indentation kept against its own collection's. */
const commentLine = (comment: Comment, column: number): string =>
  comment.text === "" ? "" : pad(Math.max(0, comment.indent - comment.base + column)) + comment.text;

/**
 * `raw` with every line moved right by `delta` columns, or left by up to `-delta`
 * leading spaces; the first line is left alone when `skipFirst`. Only spaces are
 * added or taken, and every line is moved whatever it holds, so what a block
 * scalar's lines hold after their indentation is never touched.
 */
function shifted(raw: string, delta: number, skipFirst: boolean): string[] {
  return raw.split("\n").map((full, i) => {
    const line = full.replace(/\r$/, "");
    if (line === "" || delta === 0 || (i === 0 && skipFirst)) return line;
    if (delta > 0) return pad(delta) + line;
    let strip = 0;
    while (strip < -delta && line[strip] === " ") strip++;
    return line.slice(strip);
  });
}

/** Whether the last scalar in `node` is a block scalar keeping its trailing line breaks. */
function endsKeeping(text: string, node: Node): boolean {
  if (isMap(node) || isSeq(node)) {
    const last = node.items[node.items.length - 1] as unknown;
    const child = isMap(node) ? (last as { value: Node | null } | undefined)?.value : (last as Node | undefined);
    return !!child && isNode(child) && endsKeeping(text, child);
  }
  if (!isScalar(node) || !node.range || (node.type !== "BLOCK_LITERAL" && node.type !== "BLOCK_FOLDED")) return false;
  return /^[|>][^\s]*\+/.test(text.slice(node.range[0], lineEndOf(text, node.range[0])));
}

/** `lines` from its first comment on. */
const dropLeadingBlanks = (lines: readonly string[]): string[] => {
  const first = lines.findIndex((line) => line.trim() !== "");
  return first < 0 ? [] : lines.slice(first);
};

/** A flow collection laid over several lines, whose last line closes it. */
const isFlowLines = (r: Rendered): boolean => "lines" in r && r.header !== undefined && /(^|\s)[[{]$/.test(r.header);

/** A rendered value: text on the line of its key, or lines of its own. `lead` are
 *  comment lines placed above the entry holding it and `trail` a comment after
 *  an inline one. */
type Rendered =
  | { readonly inline: string; readonly lead?: readonly Comment[]; readonly trail?: Comment }
  | { readonly lines: readonly string[]; readonly header?: string; readonly lead?: readonly Comment[]; readonly trail?: Comment; readonly head?: Comment };

/** A comment of an original file, by where it starts. */
interface Comment {
  /** The comment, or "" for a blank line. */
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** Its indentation, and the column of the collection it stood in. */
  readonly indent: number;
  readonly base: number;
}

interface Keep {
  readonly start: number;
  readonly end: number;
}

/** The node of an original tree a converged node is a changed copy of. */
interface Origin {
  readonly file: LoadedFile;
  readonly document: number;
  readonly node: Node;
  readonly path: Path;
}

/** A node's tag and anchor as written before its content. */
function propsOf(node: Node): string {
  const tag = (node as { tag?: string }).tag;
  const anchor = (node as { anchor?: string }).anchor;
  return [tag, anchor ? `&${anchor}` : undefined].filter(Boolean).join(" ");
}

const keyIndexCache = new WeakMap<object, Map<string, number>>();
const keyOf = (pair: { key: unknown }): string => (isScalar(pair.key) ? String(pair.key.value) : "");

function keyIndexOf(map: YAMLMap): Map<string, number> {
  let known = keyIndexCache.get(map);
  if (!known) {
    known = new Map();
    map.items.forEach((pair, i) => {
      if (!known!.has(keyOf(pair))) known!.set(keyOf(pair), i);
    });
    keyIndexCache.set(map, known);
  }
  return known;
}

/** Renders the converged nodes of one module. */
class Renderer {
  /** The original ranges the current anchor's output copies verbatim. */
  kept: Keep[] = [];
  /** Where each comment already written starts, so one is written once whichever entry carries it. */
  readonly emitted = new Set<number>();
  /** Where the current anchor's rewritten text ends in its file. */
  spanEnd = 0;
  /** Where the current anchor's rewritten text starts in its file. */
  spanFrom = 0;
  /** Whether the text written last ends with a scalar keeping its trailing blank lines. */
  keepsOpen = false;
  /** Starts of the comments a member passing through wrappers brought, written once per anchor. */
  carried = new Set<number>();
  /** Where the current anchor's output writes an alias as it stood. */
  readonly aliasUses = new Set<number>();

  constructor(
    private readonly files: ReadonlyMap<string, LoadedFile>,
    private readonly originals: ReadonlyMap<string, readonly unknown[]>,
  ) {}

  private origin(pointer: MigrationTreePointer): Origin | undefined {
    const file = this.files.get(pointer.file);
    const node = file && astAt(file, pointer.document, pointer.path);
    return file && node ? { file, document: pointer.document, node, path: pointer.path } : undefined;
  }

  /** Whether `child` is the very node `origin` holds at `key`. */
  private keptAs(child: MigrationRecordNode, origin: Origin, key: string | number): boolean {
    const path = [...origin.path, key];
    if ("from" in child) {
      return child.from.file === origin.file.source && child.from.document === origin.document && samePath(child.from.path, path);
    }
    if ("literal" in child) {
      const original = treeAt(this.originals.get(origin.file.source), origin.document, path);
      return original.found && original.value === child.literal;
    }
    return false;
  }

  /** The entries of a map in the order of the original, a key that is new taking
   *  the place of one removed, the rest after. */
  private ordered(
    orig: YAMLMap,
    entries: [string | number, MigrationRecordNode][],
    stoodAt: Map<string, string>,
  ): [string | number, MigrationRecordNode][] {
    const origKeys = orig.items.map(keyOf);
    const have = new Map(entries.map(([key, child]) => [String(key), [key, child] as [string | number, MigrationRecordNode]]));
    const known = new Set(origKeys);
    const fresh = entries.filter(([key]) => !known.has(String(key)));
    const out: [string | number, MigrationRecordNode][] = [];
    for (const key of origKeys) {
      const entry = have.get(key);
      if (entry) out.push(entry);
      else if (fresh.length > 0) {
        const next = fresh.shift()!;
        stoodAt.set(String(next[0]), key);
        out.push(next);
      }
    }
    // A kind the rewrite sets, standing where none was, comes first, as a declaration reads.
    const kind = fresh.findIndex(([key]) => key === "kind");
    if (kind < 0) return [...out, ...fresh];
    return [...fresh.splice(kind, 1), ...out, ...fresh];
  }

  /** The root of an anchor's output: a member that replaced the whole node
   *  brings the comments of its own entry. */
  renderRoot(node: MigrationRecordNode, anchor: { node: Node; file: LoadedFile; document: number; path: Path }, style: Style, column: number): Rendered {
    // A member that replaces the node and is read there through an alias stays that alias.
    const pointer = "from" in node ? node.from : "literal" in node ? undefined : node.origin;
    const target = pointer && this.origin(pointer)?.node;
    if (target && isMap(anchor.node) && !(pointer.file === anchor.file.source && pointer.document === anchor.document && startsWith(pointer.path, anchor.path))) {
      const doc = anchor.file.documents[anchor.document];
      for (const pair of anchor.node.items) {
        if (isAlias(pair.value) && pair.value.range && doc && pair.value.resolve(doc) === target) {
          this.kept.push({ start: pair.value.range[0], end: pair.value.range[1] });
          this.aliasUses.add(pair.value.range[0]);
          return { inline: anchor.file.text.slice(pair.value.range[0], pair.value.range[1]) };
        }
      }
    }
    const nodeStart = propsStart(anchor.file.text, anchor.node);
    // A node on a line of its own (its dash alone above it) is held at its own column.
    const owner = /^[ \t]*$/.test(anchor.file.text.slice(lineStartOf(anchor.file.text, nodeStart), nodeStart)) ? column : Math.max(column - 2, 0);
    const rendered = this.moved(this.render(node, anchor.node, style, column, owner), node, { file: anchor.file.source, document: anchor.document, path: anchor.path }, anchor.node, style);
    const lead = [...(rendered.lead ?? []), ...("head" in rendered && rendered.head ? [rendered.head] : [])].filter((c) => {
      if (this.emitted.has(c.start)) return false;
      this.emitted.add(c.start);
      return true;
    });
    const trail = "inline" in rendered || isFlowLines(rendered) ? rendered.trail : undefined;
    if (lead.length === 0 && trail === undefined) return rendered;
    for (const comment of [...lead, ...(trail ? [trail] : [])]) this.kept.push({ start: comment.start, end: comment.end });
    // Inside a flow collection a comment ends its line, so what follows the node starts a line of its own.
    const parent = anchor.path.length > 0 ? astAt(anchor.file, anchor.document, anchor.path.slice(0, -1)) : undefined;
    const rest = parent && isCollection(parent) && isFlow(parent) ? [pad(nodeStart - lineStartOf(anchor.file.text, nodeStart))] : [];
    if ("inline" in rendered) {
      const text = `${rendered.inline}${trail ? ` ${trail.text}` : ""}`;
      return lead.length === 0 && rest.length === 0 ? { inline: text } : { lines: [...lead.map((c) => commentLine(c, column)), `${pad(column)}${text}`, ...(trail ? rest : [])] };
    }
    const body = trail ? [...rendered.lines.slice(0, -1), `${rendered.lines[rendered.lines.length - 1]!} ${trail.text}`, ...rest] : rendered.lines;
    // A tag or anchor of a block value stays on the line the value starts at; comments follow it.
    if (rendered.header !== undefined && !isFlowLines(rendered)) return { lines: [...lead.map((c) => commentLine(c, column)), ...body], header: rendered.header };
    return { lines: [...lead.map((c) => commentLine(c, column)), ...(rendered.header !== undefined ? [pad(column) + rendered.header] : []), ...body] };
  }

  render(node: MigrationRecordNode, root: Node, style: Style, indent: number, owner: number): Rendered {
    if ("literal" in node) return { inline: scalarText(node.literal) };
    if ("from" in node) return this.carry(node.from, root, style, indent, owner);
    // An expansion mapping the migration rebuilt is written under its tag again.
    const marker = "map" in node ? node.map[EXPANSION_MARKER] : undefined;
    if ("map" in node && marker && "literal" in marker && typeof marker.literal === "string") {
      const { [EXPANSION_MARKER]: _marker, ...body } = node.map;
      const tag = `!${marker.literal}`;
      const rendered = this.render({ map: body, ...(node.origin ? { origin: node.origin } : {}) }, root, style, indent, owner);
      if (node.origin) return rendered;
      return "inline" in rendered ? { inline: `${tag} ${rendered.inline}` } : { lines: rendered.lines, header: rendered.header !== undefined ? `${tag} ${rendered.header}` : tag };
    }
    return this.withProps(this.renderCollection(node, root, style, indent, owner), node, root);
  }

  /** Whether `node` is written as a list. */
  private isList(node: MigrationRecordNode): boolean {
    if ("literal" in node) return false;
    if ("from" in node) return isSeq(this.origin(node.from)?.node);
    return "list" in node;
  }

  private readonly lineCarries = new WeakMap<object, boolean>();

  /** Whether `node` holds, at any depth, a member copied from a block collection, which can only be written as lines. */
  private carriesLines(node: MigrationRecordNode): boolean {
    if ("literal" in node) return false;
    const known = this.lineCarries.get(node);
    if (known !== undefined) return known;
    let answer: boolean;
    if ("from" in node) {
      const source = this.origin(node.from)?.node;
      answer = source !== undefined && isCollection(source) && !isFlow(source) && source.items.length > 0;
    } else answer = ("list" in node ? node.list : Object.values(node.map)).some((child) => this.carriesLines(child));
    this.lineCarries.set(node, answer);
    return answer;
  }

  private readonly textComments = new Map<string, { offset: number; text: string }[]>();

  /**
   * The comments inside a flow collection of the original, by the entry each stands with: above the
   * entry it precedes, or after the entry it follows on the same line; `after` are those beyond the last.
   * Undefined when it holds none.
   */
  private commentsOfFlow(file: LoadedFile, node: YAMLMap | YAMLSeq): { byEntry: Map<number, { above: Comment[]; trailing?: Comment }>; after: Comment[] } | undefined {
    const range = node.range;
    if (!range) return undefined;
    let all = this.textComments.get(file.source);
    if (!all) this.textComments.set(file.source, (all = commentsOf(file.text)));
    const inside = commentsWithin(all, range[0], range[1]);
    if (inside.length === 0) return undefined;
    const entries = entriesOf(file.text, node);
    const byEntry = new Map<number, { above: Comment[]; trailing?: Comment }>();
    const after: Comment[] = [];
    const entry = (i: number) => {
      let known = byEntry.get(i);
      if (!known) byEntry.set(i, (known = { above: [] }));
      return known;
    };
    for (const found of inside) {
      const comment: Comment = { text: found.text.trim(), start: found.offset, end: found.offset + found.text.trimEnd().length, indent: 0, base: 0 };
      if (entries.some((e) => e && e.start <= found.offset && found.offset < e.end)) continue;
      let previous = -1;
      entries.forEach((e, i) => {
        if (e && e.end <= found.offset) previous = i;
      });
      const sameLine = previous >= 0 && !file.text.slice(entries[previous]!.end, found.offset).includes("\n");
      if (sameLine) entry(previous).trailing = comment;
      else if (previous + 1 < entries.length) entry(previous + 1).above.push(comment);
      else after.push(comment);
    }
    return { byEntry, after };
  }

  /** What a rebuilt collection carries before its content in the original: its tag and anchor. */
  private withProps(r: Rendered, node: MigrationRecordNode, root: Node): Rendered {
    if ("literal" in node || "from" in node || !node.origin) return r;
    const source = this.origin(node.origin);
    if (!source || (source.node === root && isCollection(root) && !isFlow(root))) return r;
    const props = propsOf(source.node);
    if (!props) return r;
    const anchor = (source.node as { anchor?: string }).anchor;
    if (anchor) {
      const start = anchorStart(source.file.text, source.node, anchor);
      this.kept.push({ start, end: start + 1 + anchor.length });
    }
    return "inline" in r ? { ...r, inline: `${props} ${r.inline}` } : { ...r, header: r.header !== undefined ? `${props} ${r.header}` : props };
  }

  private renderCollection(node: Exclude<MigrationRecordNode, { literal: unknown } | { from: unknown }>, root: Node, style: Style, indent: number, owner: number): Rendered {
    const isList = "list" in node;
    const origin = node.origin ? this.origin(node.origin) : undefined;
    const orig = origin && isCollection(origin.node) && isMap(origin.node) === !isList ? origin.node : undefined;
    const text = origin?.file.text ?? "";
    let entries: [string | number, MigrationRecordNode][] = "list" in node ? node.list.map((child, i) => [i, child]) : Object.entries(node.map);
    if (entries.length === 0) return { inline: isList ? "[]" : "{}" };
    // A key written where another stood is the same entry, rewritten.
    const stoodAt = new Map<string, string>();
    if (orig && isMap(orig)) entries = this.ordered(orig, entries, stoodAt);
    else if (!isList) entries = [...entries.filter(([key]) => key === "kind"), ...entries.filter(([key]) => key !== "kind")];
    // A flow collection cannot hold a member copied as lines, so it is written as a block then.
    const effective: Style = style === "flow" ? (this.carriesLines(node) ? "block" : "flow") : orig ? (isFlow(orig) ? (this.carriesLines(node) ? "block" : "flow") : "block") : "block";
    const keepable = orig && (isFlow(orig) ? effective === "flow" : effective === "block");
    // A collection that is not the anchor's own has its leading comments inside the span.
    const pull = orig !== undefined && orig !== root;

    const pieces = entries.map(([key, child]) => {
      const index = !orig
        ? -1
        : isMap(orig)
          ? (keyIndexOf(orig).get(String(key)) ?? keyIndexOf(orig).get(stoodAt.get(String(key)) ?? "") ?? -1)
          : (key as number) < orig.items.length
            ? (key as number)
            : -1;
      const origChild = index >= 0 ? (isMap(orig!) ? (orig.items[index] as { value: Node | null }).value : (orig!.items[index] as Node | null)) : undefined;
      const extent = index >= 0 && orig && effective === "block" && !isFlow(orig) ? extentOf(text, orig, index, pull) : undefined;
      const kept = keepable && index >= 0 && !stoodAt.has(String(key)) && origin && this.keptAs(child, origin, key) ? (isFlow(orig!) ? extentOf(text, orig!, index) : extent) : undefined;
      const header = index >= 0 && orig && isMap(orig) && !isFlow(orig) ? headerCommentOf(text, orig, index) : undefined;
      return { key, child, index, origChild: origChild && isNode(origChild) ? (origChild as Node) : undefined, kept, extent, header };
    });

    if (effective === "flow") {
      const notes = pieces.map(() => ({ above: [] as Comment[], trailing: undefined as Comment | undefined }));
      const parts = pieces.map((piece, i) => {
        // A copy spread over lines keeps its indentation only where it stood, so it is rendered again.
        if (piece.kept && !text.slice(piece.kept.start, piece.kept.end).includes("\n")) {
          this.kept.push({ start: piece.kept.start, end: piece.kept.end });
          notes[i]!.above.push(...this.through(piece.child, origin && orig ? { file: origin.file.source, document: origin.document, path: [...origin.path, piece.key] } : undefined, root, "flow"));
          return text.slice(piece.kept.start, piece.kept.end).replace(/^[\s,]+/, "").replace(/\s+$/, "");
        }
        const r = this.moved(
          this.render(piece.child, root, "flow", indent, owner),
          piece.child,
          origin && orig ? { file: origin.file.source, document: origin.document, path: [...origin.path, piece.key] } : undefined,
          root,
          "flow",
        );
        // The comments an entry brought along stand with it.
        notes[i]!.above.push(...(r.lead ?? []), ...("head" in r && r.head ? [r.head] : []));
        if (r.trail) notes[i]!.trailing = r.trail;
        const inline = "inline" in r ? r.inline : `${r.header ?? ""}\n${r.lines.join("\n")}`;
        return isList ? inline : `${keyText(String(piece.key))}: ${inline}`;
      });
      const held = orig && isFlow(orig) && origin ? this.commentsOfFlow(origin.file, orig) : undefined;
      if (held || notes.some((n) => n.above.length > 0 || n.trailing)) {
        // A flow collection holding comments is laid out one entry to a line, each comment beside its entry.
        const [open, close] = isList ? ["[", "]"] : ["{", "}"];
        const out: string[] = [];
        const put = (comment: Comment): boolean => {
          if (this.emitted.has(comment.start)) return false;
          this.emitted.add(comment.start);
          this.kept.push({ start: comment.start, end: comment.end });
          return true;
        };
        pieces.forEach((piece, i) => {
          const about = piece.index >= 0 ? held?.byEntry.get(piece.index) : undefined;
          for (const comment of [...(about?.above ?? []), ...notes[i]!.above]) if (put(comment)) out.push(`${pad(indent)}${comment.text}`);
          const trailing = [about?.trailing, notes[i]!.trailing].filter((c): c is Comment => c !== undefined);
          let note = "";
          for (const comment of trailing) {
            if (!put(comment)) continue;
            if (note === "" && !parts[i]!.includes("\n")) note = ` ${comment.text}`;
            else out.push(`${pad(indent)}${comment.text}`);
          }
          out.push(`${pad(indent)}${parts[i]},${note}`);
        });
        for (const comment of held?.after ?? []) if (put(comment)) out.push(`${pad(indent)}${comment.text}`);
        return { header: open, lines: [...out, `${pad(Math.max(indent - 2, owner + 1))}${close}`] };
      }
      return { inline: isList ? `[${parts.join(", ")}]` : `{ ${parts.join(", ")} }` };
    }

    // Block: entries sit at the column asked for; kept text moves by what that differs from its own.
    const column = indent;
    const origBase = orig && !isFlow(orig) ? columnOfCollection(text, orig) : 0;
    const delta = orig && !isFlow(orig) ? column - origBase : 0;
    const lines: string[] = [];
    const emit = (piece: (typeof pieces)[number]): void => {
      if (piece.kept) {
        this.kept.push({ start: piece.kept.start, end: piece.kept.end });
        for (const comment of this.through(piece.child, origin && orig ? { file: origin.file.source, document: origin.document, path: [...origin.path, piece.key] } : undefined, root, "block")) {
          if (this.emitted.has(comment.start)) continue;
          this.emitted.add(comment.start);
          this.kept.push({ start: comment.start, end: comment.end });
          lines.push(commentLine(comment, column));
        }
        const raw = text.slice(piece.kept.start, piece.kept.end);
        if (piece.kept.lineStart) lines.push(...shifted(raw, delta, false));
        else {
          const [first, ...rest] = shifted(raw, delta, true);
          lines.push(pad(column) + first, ...rest);
        }
        this.keepsOpen = piece.origChild !== undefined && endsKeeping(text, piece.origChild);
        return;
      }
      this.keepsOpen = false;
      const childIndent =
        piece.origChild && isCollection(piece.origChild) && !isFlow(piece.origChild) && orig && !isFlow(orig) && this.isList(piece.child) === isSeq(piece.origChild)
          ? column + columnOfCollection(text, piece.origChild) - columnOfCollection(text, orig)
          : column + 2;
      // A list written level with its key stays so.
      const compact =
        !isList && piece.origChild !== undefined && isSeq(piece.origChild) && !isFlow(piece.origChild) && orig !== undefined && !isFlow(orig) &&
        this.isList(piece.child) && columnOfCollection(text, piece.origChild) === origBase;
      let r = this.moved(
        this.render(piece.child, root, "block", Math.max(childIndent, column + (isList ? 2 : compact ? 0 : 1)), column),
        piece.child,
        origin && orig ? { file: origin.file.source, document: origin.document, path: [...origin.path, piece.key] } : undefined,
        root,
        "block",
      );
      // The comments of an entry stay with it, each written once.
      const around = piece.extent ? commentsOfExtent(text, piece.extent, origBase) : undefined;
      const asFlowLines = isFlowLines(r);
      const candidate = "inline" in r ? (/^(\S+ )?[|>]/.test(r.inline) ? undefined : (r.trail ?? piece.header ?? around?.trailing)) : asFlowLines ? (r.trail ?? piece.header ?? around?.trailing) : !isList ? piece.header ?? ("head" in r ? r.head : undefined) : undefined;
      // Two comments after one value (its own, the key's and the entry's) cannot all follow it: the others stand above.
      const second = "inline" in r || asFlowLines ? [piece.header, around?.trailing].filter((c): c is Comment => c !== undefined && c.start !== candidate?.start) : [];
      for (const comment of [...(around?.above ?? []), ...(r.lead ?? []), ...second, ...((isList || piece.header) && "head" in r && r.head ? [r.head] : [])]) {
        if (this.emitted.has(comment.start)) continue;
        this.emitted.add(comment.start);
        this.kept.push({ start: comment.start, end: comment.end });
        lines.push(commentLine(comment, column));
      }
      const trailing = candidate && !this.emitted.has(candidate.start) ? candidate : undefined;
      if (trailing) {
        this.emitted.add(trailing.start);
        this.kept.push({ start: trailing.start, end: trailing.end });
      }
      const tail = trailing ? ` ${trailing.text}` : "";
      if (trailing && "lines" in r && asFlowLines) {
        // After the closing bracket of a flow collection laid over lines.
        r = { ...r, lines: [...r.lines.slice(0, -1), `${r.lines[r.lines.length - 1]!}${tail}`] };
      }
      if (isList) {
        if ("inline" in r) lines.push(`${pad(column)}- ${r.inline}${tail}`);
        else if (r.header !== undefined) lines.push(`${pad(column)}- ${r.header}`, ...r.lines);
        else {
          // Comments that now open the item stand above its dash.
          const open = r.lines.findIndex((line) => line.trim() !== "" && !line.trim().startsWith("#"));
          // Blank lines before the first comment stood inside the entry the item lost; written above the dash they would join the item before.
          for (const line of dropLeadingBlanks(r.lines.slice(0, Math.max(open, 0)))) lines.push(line.trim() === "" ? "" : pad(column) + line.trim());
          const rest = r.lines.slice(Math.max(open, 0));
          // The first line keeps the width the item's other lines are aligned to.
          const lead = rest[0]!.length - rest[0]!.trimStart().length;
          lines.push(`${pad(column)}-${pad(Math.max(1, lead - column - 1))}${rest[0]!.trimStart()}`, ...rest.slice(1));
        }
      } else {
        const k = keyText(String(piece.key));
        if ("inline" in r) lines.push(`${pad(column)}${k}: ${r.inline}${tail}`);
        else lines.push(`${pad(column)}${k}:${r.header !== undefined ? ` ${r.header}` : ""}${trailing && !asFlowLines ? tail : ""}`, ...r.lines);
      }
    };
    for (const piece of pieces) {
      const start = lines.length;
      const afterKeep = this.keepsOpen;
      this.keepsOpen = false;
      emit(piece);
      // Blank lines straight after a scalar keeping them (`|+`) would be its own: the gap between entries goes.
      if (afterKeep) while (start < lines.length && lines[start]!.trim() === "") lines.splice(start, 1);
    }
    return { lines };
  }

  /**
   * A node of the original trees written where it did not stand: a block
   * collection is copied line by line, comments, tags and styles as written,
   * its indentation moved to `indent`; anything else on its own line or inline.
   * The comments of the entry it stood at come with it.
   */
  private carry(from: MigrationTreePointer, root: Node, style: Style, indent: number, owner: number): Rendered {
    const source = this.origin(from);
    if (!source) throw new Error(`no source for ${from.file} /${from.path.join("/")}`);
    const { file, node } = source;
    const text = file.text;
    const withComments = (r: Rendered): Rendered => this.attach(r, this.entryComments(source, root, style));
    if (isCollection(node) && !isFlow(node) && node.items.length > 0) {
      const first = extentOf(text, node, 0, true);
      const last = extentOf(text, node, node.items.length - 1);
      if (!first || !last) throw new Error(`${from.file} /${from.path.join("/")} cannot be located`);
      this.kept.push({ start: first.start, end: last.end });
      const lines = shifted(text.slice(first.start, last.end), indent - columnOfCollection(text, node), false);
      // The blank lines a scalar ending the collection keeps (`|+`) are its own, so they go with it, while the entry's span holds them.
      this.keepsOpen = endsKeeping(text, node);
      if (this.keepsOpen) {
        let at = nextLineStart(text, last.end);
        while (at < this.spanEnd && at < text.length && /^[ \t]*\r?$/.test(text.slice(at, lineEndOf(text, at)))) {
          this.emitted.add(at);
          this.kept.push({ start: at, end: lineEndOf(text, at) });
          lines.push("");
          at = nextLineStart(text, at);
        }
      }
      const props = propsOf(node);
      const anchor = (node as { anchor?: string }).anchor;
      if (anchor) {
        const start = anchorStart(text, node, anchor);
        this.kept.push({ start, end: start + 1 + anchor.length });
      }
      return withComments(props ? { lines, header: props } : { lines });
    }
    // A scalar or a flow collection spread over several lines moves with the entry holding it.
    // A flow collection inside others is laid out against the block collection holding them all.
    let up = source.path.length - 1;
    let parent = up >= 0 ? astAt(file, source.document, source.path.slice(0, up)) : undefined;
    while (parent && isCollection(parent) && isFlow(parent) && up > 0) parent = astAt(file, source.document, source.path.slice(0, --up));
    const wasAt = parent && isCollection(parent) && !isFlow(parent) ? columnOfCollection(text, parent) : owner;
    return withComments(this.carryInline(file, node, style, owner - wasAt));
  }

  /** `r` with the comments of the entry its content stood at. */
  private attach(r: Rendered, comments: { lead: Comment[]; trail?: Comment; head?: Comment }): Rendered {
    const trail = ("inline" in r && !/^(\S+ )?[|>]/.test(r.inline)) || isFlowLines(r) ? comments.trail : undefined;
    // A comment after `key:` stays after the key it moves to when the value is lines of its own, and stands above the entry otherwise.
    const onKey = comments.head !== undefined && "lines" in r && !isFlowLines(r);
    const lead = [...(r.lead ?? []), ...comments.lead, ...(comments.head && !onKey ? [comments.head] : [])];
    return { ...r, ...(lead.length > 0 ? { lead } : {}), ...(trail ? { trail } : {}), ...(onKey ? { head: comments.head } : {}) } as Rendered;
  }

  /** The comments of the entries a member was held at between where it moved up from and the position it replaces, each written once. */
  through(child: MigrationRecordNode, expected: { file: string; document: number; path: Path } | undefined, root: Node, style: Style): Comment[] {
    if ("literal" in child || !expected) return [];
    const pointer = "from" in child ? child.from : child.origin;
    if (!pointer || pointer.file !== expected.file || pointer.document !== expected.document) return [];
    const found: Comment[] = [];
    // A comment after the tag or anchor of the node a member replaced stands above what takes its place.
    if (!samePath(pointer.path, expected.path) && typeof expected.path[expected.path.length - 1] === "number") {
      const replaced = this.origin(expected);
      const node = replaced?.node;
      if (replaced && node && isCollection(node) && !isFlow(node)) {
        const own = (node as { range?: [number, number, number] | null }).range?.[0] ?? 0;
        const first = lineStartOf(replaced.file.text, own);
        // The props sit on the lines before the first entry: the last line of a dash or key that carries them.
        let at = first;
        const ownLine = replaced.file.text.slice(first, lineEndOf(replaced.file.text, first));
        while (at > 0 && !/^[ \t]*-[ \t]/.test(ownLine)) {
          at = lineStartOf(replaced.file.text, at - 1);
          const line = replaced.file.text.slice(at, lineEndOf(replaced.file.text, at));
          const m = /(?:^|[\s:-])((?:[!&][^\s#]*[ \t]+)+)(#.*?)[ \t]*\r?$/.exec(line) ?? /^[ \t]*-([ \t]+)(#.*?)[ \t]*\r?$/.exec(line);
          if (m) {
            const text = m[2]!.trimEnd();
            const start = at + line.lastIndexOf(text);
            if (start >= this.spanFrom && !this.carried.has(start)) found.push({ text, start, end: start + text.length, indent: 0, base: 0 });
            break;
          }
          if (line.trim() !== "" && !line.trim().startsWith("#")) break;
        }
      }
    }
    for (const c of found) this.carried.add(c.start);
    let common = 0;
    while (common < expected.path.length && common < pointer.path.length && expected.path[common] === pointer.path[common]) common++;
    if (pointer.path.length <= common + 1 && !(common === expected.path.length && pointer.path.length > common)) return found;
    const base = { file: expected.file, document: expected.document, path: pointer.path.slice(0, common) };
    const passed = this.passedThrough(pointer, base, root, style, common === expected.path.length).filter((c) => !this.carried.has(c.start));
    for (const c of passed) this.carried.add(c.start);
    return [...found, ...passed];
  }

  /** A changed copy written where it did not stand brings the comments of the entry it stood at. */
  moved(r: Rendered, child: MigrationRecordNode, expected: { file: string; document: number; path: Path } | undefined, root: Node, style: Style): Rendered {
    if ("literal" in child) return r;
    const pointer = "from" in child ? child.from : child.origin;
    if (!pointer) return r;
    let out = r;
    const through = this.through(child, expected, root, style);
    if (through.length > 0) out = { ...out, lead: [...through, ...(out.lead ?? [])] } as Rendered;
    if ("from" in child) return out;
    if (expected && pointer.file === expected.file && pointer.document === expected.document && samePath(pointer.path, expected.path)) return out;
    const source = this.origin(pointer);
    if (!source) return out;
    const had = new Set((out.lead ?? []).map((c) => c.start));
    const own = this.entryComments(source, root, style);
    return this.attach(out, { lead: own.lead.filter((c) => !had.has(c.start)), ...(own.trail && !had.has(own.trail.start) ? { trail: own.trail } : {}), ...(own.head && !had.has(own.head.start) ? { head: own.head } : {}) });
  }

  /** The comments of the entries a member was held at between the node it replaced and itself, and what follows the last entry of that node. */
  private passedThrough(pointer: MigrationTreePointer, expected: { file: string; document: number; path: Path }, root: Node, style: Style, replacing: boolean): Comment[] {
    const out: Comment[] = [];
    for (let n = expected.path.length + 1; n < pointer.path.length; n++) {
      const held = this.origin({ file: pointer.file, document: pointer.document, path: pointer.path.slice(0, n) });
      const found = held && this.entryComments(held, root, style);
      if (found) out.push(...found.lead, ...(found.head ? [found.head] : []), ...(found.trail ? [found.trail] : []));
      if (held && isMap(held.node) && isFlow(held.node)) out.push(...(this.commentsOfFlow(held.file, held.node)?.after ?? []));
    }
    const replaced = replacing ? this.origin({ file: expected.file, document: expected.document, path: expected.path }) : undefined;
    if (replaced && isMap(replaced.node) && isFlow(replaced.node)) out.push(...(this.commentsOfFlow(replaced.file, replaced.node)?.after ?? []));
    return out.filter((c, i) => out.findIndex((o) => o.start === c.start) === i);
  }

  /** The comments of the entry of `source` in its map: those above it when it is
   *  not the first, and the one after it. */
  private entryComments(source: Origin, root: Node, style: Style): { lead: Comment[]; trail?: Comment; head?: Comment } {
    const none = { lead: [] as Comment[] };
    if (source.path.length === 0) return none;
    const parent = astAt(source.file, source.document, source.path.slice(0, -1));
    if (!parent || !isMap(parent)) return none;
    const index = keyIndexOf(parent).get(String(source.path[source.path.length - 1]));
    if (index === undefined) return none;
    if (isFlow(parent)) {
      const held = this.commentsOfFlow(source.file, parent);
      const about = held?.byEntry.get(index);
      // What follows the last entry before the bracket stands with it.
      const below = held && index === parent.items.length - 1 ? held.after : [];
      return about || below.length > 0 ? { lead: [...(about?.above ?? []), ...below], ...(about?.trailing ? { trail: about.trailing } : {}) } : none;
    }
    const extent = extentOf(source.file.text, parent, index, parent !== root);
    if (!extent) return none;
    const found = commentsOfExtent(source.file.text, extent, columnOfCollection(source.file.text, parent));
    const head = style === "flow" ? undefined : headerCommentOf(source.file.text, parent, index);
    return { lead: found.above, ...(found.trailing ? { trail: found.trailing } : {}), ...(head ? { head } : {}) };
  }

  /** A scalar or flow collection copied from `node`, laid out for a position of `style`. */
  private carryInline(file: LoadedFile, node: Node, style: Style, delta: number): Rendered {
    const text = file.text;
    const tag = (node as { tag?: string }).tag;
    const start = propsStart(text, node);
    if (isScalar(node)) {
      const range = node.range;
      const raw = range ? text.slice(start, valueEnd(text, node)) : "";
      const body = raw === "" ? (tag ? `${tag}` : "null") : raw;
      if (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED") {
        // A scalar keeping its trailing line breaks (`|+`) reads the blank lines that follow it, which a move changes: it is quoted.
        if (style === "flow" || /^(\S+ )?[|>][^\s]*\+/.test(body)) {
          const quoted = `${tag ? `${tag} ` : ""}${JSON.stringify(String(node.value))}`;
          // The comment on the scalar's header line stays after it.
          const first = body.split("\n")[0]!.replace(/\r$/, "");
          const hash = first.search(/\s#/);
          if (style === "flow" || hash < 0) return { inline: quoted };
          this.kept.push({ start, end: start + first.length });
          return { inline: quoted, trail: { text: first.slice(hash).trim(), start: start + hash + 1, end: start + first.length, indent: 0, base: 0 } };
        }
        // Every line moves by what the entry holding it moves, as written: what a line holds
        // after its indentation, a tab or a space, is the scalar's own.
        if (range) this.kept.push({ start, end: valueEnd(text, node) });
        return { inline: shifted(body, delta, true).join("\n") };
      }
      if (range) this.kept.push({ start, end: valueEnd(text, node) });
      return { inline: shifted(body, delta, true).join("\n") };
    }
    if (isCollection(node)) {
      this.kept.push({ start, end: valueEnd(text, node) });
      return { inline: shifted(text.slice(start, valueEnd(text, node)), delta, true).join("\n") };
    }
    if (isAlias(node) && node.range) {
      this.kept.push({ start: node.range[0], end: node.range[1] });
      return { inline: text.slice(node.range[0], node.range[1]) };
    }
    throw new Error("a node of this kind cannot be copied");
  }
}

interface AnchorState {
  readonly index: number;
  readonly source: string;
  readonly file: LoadedFile | undefined;
  readonly document: number;
  readonly path: Path;
  readonly node: Node | undefined;
  /** Why this node cannot be written on its own. */
  reason?: string;
  /** The anchor or alias behind the reason, when that is it. */
  hold?: { at: string; what: string };
  /** Left as written: another rewrite writes what it reads. */
  skip?: boolean;
  /** The hand-over reason that withholds it, with whether it is the member reported. */
  group?: { reason: string; reported: boolean; migration: string };
  migrations: { code: string; module: string }[];
}

/** The comment tokens of a file with their offsets. */
function commentsOf(text: string): { offset: number; text: string }[] {
  const out: { offset: number; text: string }[] = [];
  let offset = 0;
  for (const token of new Lexer().lex(text)) {
    if (token.length === 1 && token.charCodeAt(0) < 0x20 && token !== "\n" && token !== "\t") continue;
    if (token.startsWith("#")) out.push({ offset, text: token });
    offset += token.length;
  }
  return out;
}

/** The edits that write `input.record` into the module's own files. */
export function planLibraryWriteBack(input: LibraryWriteBackInput): LibraryWriteBack {
  const scans = new Map<string, DocumentAnchors>();
  const scanOf = (file: LoadedFile, document: number): DocumentAnchors => {
    const key = `${file.source}\0${document}`;
    let known = scans.get(key);
    if (!known) scans.set(key, (known = anchorsOf(file, document)));
    return known;
  };
  const label = input.fileLabel ?? ((source: string) => source);
  const files = new Map(input.files.map((file) => [file.source, file]));
  const renderer = new Renderer(files, input.originals);
  const place = (file: LoadedFile, offset: number): string => {
    const { line, column } = lineColumn(file.text, offset);
    return `${label(file.source)}:${line}:${column}`;
  };

  const stale = new Set(migrationRecordMismatches(input.record, (source) => files.get(source)?.text));
  const anchors: AnchorState[] = input.record.entries.map((entry, index) => {
    const file = files.get(entry.anchor.file);
    const node = file && astAt(file, entry.anchor.document, entry.anchor.path);
    return { index, source: entry.anchor.file, file, document: entry.anchor.document, path: entry.anchor.path, node, migrations: [] };
  });

  // Anchors are outermost, so a pointer lies beneath at most one: found by its prefixes.
  const anchorAt = new Map(anchors.map((a) => [JSON.stringify([a.source, a.document, a.path.map(String)]), a]));
  const containing = (pointer: MigrationTreePointer): AnchorState | undefined => {
    const path = pointer.path.map(String);
    for (let length = path.length; length >= 0; length--) {
      const found = anchorAt.get(JSON.stringify([pointer.file, pointer.document, path.slice(0, length)]));
      if (found) return found;
    }
    return undefined;
  };

  for (const finding of input.findings) {
    if (finding.code === "MIGRATION_FAILED" || finding.modulePath !== input.record.module) continue;
    const anchor = containing(finding.at);
    if (anchor && !anchor.migrations.some((m) => m.code === finding.code && m.module === finding.library.module)) {
      anchor.migrations.push({ code: finding.code, module: finding.library.module });
    }
  }

  // Each anchor's own obstacles.
  anchors.forEach((anchor, i) => {
    const entry = input.record.entries[i]!;
    const where = anchor.file ? `${place(anchor.file, anchor.node ? propsStart(anchor.file.text, anchor.node) : 0)} (${pointerOf(anchor.path)})` : anchor.source;
    if (!anchor.file) anchor.reason = `${label(anchor.source)} is not one of the module's own files, so it is not written.`;
    else if (input.blockedFiles?.has(anchor.source)) anchor.reason = input.blockedFiles.get(anchor.source)!;
    else if (stale.has(anchor.source)) anchor.reason = `${label(anchor.source)} changed after it was loaded. Run again.`;
    else if (!anchor.node) {
      const through = aliasOnPath(anchor.file, anchor.document, anchor.path);
      const def = through && scanOf(anchor.file, anchor.document).defs.get(through);
      if (def && containing({ file: anchor.source, document: anchor.document, path: def.path })) anchor.skip = true;
      else if (through) {
        anchor.reason = `${where} lies in the value \`*${through}\` reads, which no rewrite writes. Write the value out in place of the alias, then run again.`;
      } else anchor.reason = `${where} cannot be located in the file. Fix it by hand.`;
    }
    else if (isAlias(anchor.node)) {
      // An alias is the anchored value, which the rewrite of its definition writes.
      const name = anchor.node.source;
      const def = scanOf(anchor.file, anchor.document).defs.get(name);
      if (def && containing({ file: anchor.source, document: anchor.document, path: def.path })) anchor.skip = true;
      else anchor.reason = `${where} reads \`&${name}\` through \`*${name}\`, and no rewrite writes the anchored value. Write the value out in place of the alias, then run again.`;
    } else if ((anchor.node as { tag?: string }).tag) anchor.reason = `${where} carries a tag the rewrite would drop. Fix it by hand.`;
    else {
      for (const from of pointers(entry.node)) {
        const sourceFile = files.get(from.file);
        if (sourceFile && astAt(sourceFile, from.document, from.path)) continue;
        // A path inside the anchor that runs through an alias reads the value its definition holds.
        const through = sourceFile ? aliasOnPath(sourceFile, from.document, from.path) : undefined;
        if (through && sourceFile && from.file === anchor.source && from.document === anchor.document && startsWith(from.path, anchor.path)) {
          anchor.reason = `${where} reads \`&${through}\` through \`*${through}\`, and the rewrite would have to write the value in its place. Write the value out in place of the alias, then run again.`;
          return;
        }
        if (from.file === anchor.source && from.document === anchor.document && startsWith(from.path, anchor.path)) continue;
        anchor.reason = `${where} copies ${label(from.file)} ${pointerOf(from.path)}, which cannot be located in the file. Fix it by hand.`;
        return;
      }
    }
  });

  // A hand-over is written whole or not at all.
  const groupReports: LibraryUnwritableReport[] = [];
  const intactGroups: { head: string; group: AnchorState[] }[] = [];
  for (const handOver of input.handOvers) {
    if (handOver.modulePath !== input.record.module) continue;
    const members = [handOver.referent, ...handOver.members];
    const group = [...new Set(members.map(containing).filter((a): a is AnchorState => a !== undefined))];
    const blocking = group.find((a) => a.reason !== undefined);
    const referentFile = files.get(handOver.referent.file);
    const referentAt = referentFile
      ? place(referentFile, propsStart(referentFile.text, astAt(referentFile, handOver.referent.document, handOver.referent.path) ?? (referentFile.documents[handOver.referent.document]!.contents as Node)))
      : label(handOver.referent.file);
    const head = `the hand-over of ${handOver.label} (${referentAt}) has an unwritable member —`;
    if (!blocking) {
      intactGroups.push({ head, group });
      continue;
    }
    const finalReason = blocking.hold
      ? `${head} ${blocking.hold.at} holds ${blocking.hold.what}. Remove the ${blocking.hold.what.includes("alias") ? "alias" : "anchor"} and run again.`
      : `${head} ${blocking.reason}`;
    for (const a of group) a.group ??= { reason: finalReason, reported: false, migration: handOver.migration };
    if (blocking.file && !blocking.group!.reported) {
      blocking.group!.reported = true;
      const at = blocking.node ? propsStart(blocking.file.text, blocking.node) : 0;
      const { line, column } = lineColumn(blocking.file.text, at);
      groupReports.push({
        migration: handOver.migration,
        module: handOver.library,
        source: blocking.source,
        path: pointerOf(blocking.path),
        line,
        column,
        reason: finalReason,
      });
    }
  }

  const comments = new Map<string, { offset: number; text: string }[]>();
  const commentsIn = (file: LoadedFile) => {
    let found = comments.get(file.source);
    if (!found) comments.set(file.source, (found = commentsOf(file.text)));
    return found;
  };

  const edits = new Map<string, TextEdit[]>();
  const rewrites: LibraryRewriteReport[] = [];
  const unwritable: LibraryUnwritableReport[] = [...groupReports];
  const dropped: LibraryDroppedComment[] = [];
  const written: { anchor: AnchorState; edit: TextEdit; dropped: LibraryDroppedComment[]; covered: Keep[] }[] = [];

  const aliasUses = new Set<string>();
  const lateFailures = new Map<AnchorState, string>();
  const failAnchor = (anchor: AnchorState, reason: string) => {
    const at = anchor.file && anchor.node ? lineColumn(anchor.file.text, propsStart(anchor.file.text, anchor.node)) : { line: 1, column: 1 };
    unwritable.push({
      migration: anchor.migrations[0]?.code ?? "LIBRARY_MIGRATION",
      module: anchor.migrations[0]?.module ?? "",
      source: anchor.source,
      path: pointerOf(anchor.path),
      line: at.line,
      column: at.column,
      reason,
    });
  };

  for (const anchor of anchors) {
    const entry = input.record.entries[anchor.index]!;
    if (anchor.group || anchor.skip) continue;
    if (anchor.reason) {
      failAnchor(anchor, anchor.reason);
      continue;
    }
    const file = anchor.file!;
    const node = anchor.node!;
    const text = file.text;
    renderer.kept = [];
    renderer.emitted.clear();
    renderer.carried.clear();
    renderer.keepsOpen = false;
    renderer.spanFrom = isCollection(node) && !isFlow(node) && node.items.length > 0 ? (extentOf(text, node, 0)?.start ?? 0) : propsStart(text, node);
    renderer.spanEnd = isCollection(node) && !isFlow(node) && node.items.length > 0 ? (extentOf(text, node, node.items.length - 1)?.end ?? 0) : valueEnd(text, node);
    renderer.aliasUses.clear();
    let rendered: Rendered;
    try {
      const style: Style = isCollection(node) ? (isFlow(node) ? "flow" : "block") : "flow";
      const nodeStart = propsStart(text, node);
      // A flow collection laid over lines keeps its entries to the right of where it opens.
      const column = isCollection(node) ? (isFlow(node) ? nodeStart - lineStartOf(text, nodeStart) + 1 : columnOfCollection(text, node)) : 0;
      rendered = renderer.renderRoot(entry.node, { node, file, document: anchor.document, path: anchor.path }, style, column);
    } catch (error) {
      lateFailures.set(anchor, `${place(file, propsStart(text, node))} (${pointerOf(anchor.path)}) cannot be rendered: ${error instanceof Error ? error.message : String(error)}. Fix it by hand.`);
      continue;
    }
    let spanStart: number;
    let spanEnd: number;
    if (isCollection(node) && !isFlow(node)) {
      const last = node.items.length - 1;
      const first = extentOf(text, node, 0);
      const closing = extentOf(text, node, last);
      if (!first || !closing) {
        lateFailures.set(anchor, `${place(file, propsStart(text, node))} (${pointerOf(anchor.path)}) cannot be located in the file. Fix it by hand.`);
        continue;
      }
      spanStart = first.start;
      spanEnd = closing.end;
    } else {
      spanStart = propsStart(text, node);
      spanEnd = valueEnd(text, node);
      if (isScalar(node) && node.range && node.range[1] === node.range[0]) spanEnd = spanStart;
    }
    // Blank lines after a scalar keeping them are its own: those that followed the node stood outside it, so they go.
    if (renderer.keepsOpen) {
      for (let at = nextLineStart(text, spanEnd); at < text.length && /^[ \t]*\r?$/.test(text.slice(at, lineEndOf(text, at))); at = nextLineStart(text, at)) spanEnd = lineEndOf(text, at);
    }
    // A node holds one anchor: the member that replaced one that has its own keeps whichever an alias reads.
    const outer = isCollection(node) && !isFlow(node) ? (node as { anchor?: string }).anchor : undefined;
    // The text carrying the member's own anchor: its header, the value itself, or the first line that is not a comment.
    const open0 = "lines" in rendered ? rendered.lines.findIndex((line) => line.trim() !== "" && !line.trim().startsWith("#")) : -1;
    const carrier = "inline" in rendered ? rendered.inline : rendered.header !== undefined ? rendered.header : (rendered.lines[open0] ?? "");
    const given = outer ? /(?:^|\s)&([^\s,\]}#]+)/.exec(carrier.startsWith("\n") ? "" : carrier.split("\n")[0]!) : null;
    if (outer && given) {
      const reads = (name: string) => scanOf(file, anchor.document).uses.some((use) => use.name === name);
      const withCarrier = (text0: string): Rendered =>
        "inline" in rendered
          ? { ...rendered, inline: text0 }
          : rendered.header !== undefined
            ? { ...rendered, header: text0.trim() === "" ? undefined : text0 }
            : { ...rendered, lines: rendered.lines.flatMap((line, i) => (i !== open0 ? [line] : text0.trim() === "" ? [] : [text0])) };
      if (!reads(given[1]!)) {
        const [first, ...rest] = carrier.split("\n");
        const stripped = first!.replace(new RegExp(`(^|\\s)&${given[1]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[ \\t]+|$)`), "$1");
        const indent0 = /^\s*/.exec(stripped)![0];
        rendered = withCarrier([indent0 + stripped.trimStart().trimEnd(), ...rest].join("\n"));
      } else if (!reads(outer)) {
        // The comment after the anchor dropped from the line the rewrite now starts on stands above what takes its place.
        const from = anchorStart(text, node, outer);
        const note = /#.*/.exec(text.slice(from, lineEndOf(text, from)).replace(/\r$/, ""));
        if (note && from + note.index < renderer.spanFrom && !renderer.emitted.has(from + note.index)) {
          const at = from + note.index;
          const comment = note[0].trimEnd();
          renderer.kept.push({ start: at, end: at + comment.length });
          rendered = "inline" in rendered ? { lines: [comment, rendered.inline] } : rendered.header !== undefined ? { ...rendered, header: `${rendered.header} ${comment}` } : { ...rendered, lines: [comment, ...rendered.lines] };
        }
        spanStart = from;
      }
      else {
        lateFailures.set(anchor, `${place(file, propsStart(text, node))} (${pointerOf(anchor.path)}) is anchored as \`&${outer}\` and the member replacing it as \`&${given[1]}\`, and an alias reads each. Write one of the values out in place of its aliases, then run again.`);
        continue;
      }
    }
    let newText: string;
    if ("inline" in rendered) newText = rendered.inline;
    else if (rendered.header !== undefined) newText = `${rendered.header}\n${rendered.lines.join("\n")}`;
    else {
      const open = rendered.lines.findIndex((line) => line.trim() !== "" && !line.trim().startsWith("#"));
      const before = text.slice(lineStartOf(text, spanStart), spanStart);
      if (open > 0 && /^[ \t]*(?:-[ \t]+)+$/.test(before)) {
        // Comments that now open an item stand above its dash.
        const dash = before.indexOf("-");
        const above = dropLeadingBlanks(rendered.lines.slice(0, open)).map((line) => (line.trim() === "" ? "" : pad(dash) + line.trim()));
        spanStart = lineStartOf(text, spanStart);
        newText = [...above, before + rendered.lines[open]!.trimStart(), ...rendered.lines.slice(open + 1)].join("\n");
      } else newText = rendered.lines.join("\n").replace(/^\s+/, "");
    }
    // A comment needs white space before it.
    if (newText.startsWith("#") && spanStart > 0 && !/\s/.test(text[spanStart - 1]!)) newText = ` ${newText}`;
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    let eolNewText = newText.replace(/\r?\n/g, eol);
    // Blank lines a scalar keeping them ends with need a line break after the last, which the end of the file may lack.
    if (spanEnd >= text.length && eolNewText.endsWith(eol)) eolNewText += eol;
    const keptRanges = renderer.kept;
    const covered = mergedRanges(keptRanges);
    for (const offset of renderer.aliasUses) aliasUses.add(`${file.source}\0${offset}`);
    const lost = commentsWithin(commentsIn(file), spanStart, spanEnd)
      .filter((c) => !isCovered(covered, c.offset))
      .map((c) => {
        const { line, column } = lineColumn(text, c.offset);
        return { source: file.source, line, column, text: c.text, migration: anchor.migrations[0]?.code ?? "" };
      });
    written.push({ anchor, edit: { start: spanStart, end: spanEnd, newText: eolNewText }, dropped: lost, covered });
  }

  // A name an alias reads stays what it names: its definition is written again where it stood
  // (and unchanged when something carries the alias as written), or nothing reads it any more.
  const touched = new Set<string>();
  const keyOfPath = (file: string, document: number, path: Path) => `${file}\0${document}\0${path.map(String).join("\u0001")}`;
  for (const entry of input.record.entries) {
    touched.add(keyOfPath(entry.anchor.file, entry.anchor.document, entry.anchor.path));
    for (const origin of composedOrigins(entry.node)) {
      for (let length = origin.path.length; length >= 0; length--) touched.add(keyOfPath(origin.file, origin.document, origin.path.slice(0, length)));
    }
  }
  const anchorPrefixes = new Set<string>();
  for (const a of anchors) {
    for (let length = a.path.length; length >= 0; length--) anchorPrefixes.add(keyOfPath(a.source, a.document, a.path.slice(0, length)));
  }
  const writtenOf = new Map(written.map((item) => [item.anchor, item]));
  for (const item of written) {
    const { anchor } = item;
    const file = anchor.file!;
    const { defs, uses } = scanOf(file, anchor.document);
    for (const def of defs.values()) {
      if (def.start < item.edit.start || def.start >= item.edit.end) continue;
      const readers = uses.filter((u) => u.name === def.name);
      if (readers.length === 0) continue;
      const here = `${place(file, def.start)} (${pointerOf(def.path)})`;
      const first = `\`*${def.name}\` at ${place(file, readers[0]!.start)}`;
      if (!isCovered(item.covered, def.start)) {
        lateFailures.set(anchor, `${here} defines \`&${def.name}\`, which ${first} reads, and this rewrite no longer writes it. Write the value out in place of the alias, then run again.`);
        continue;
      }
      if (!touched.has(keyOfPath(anchor.source, anchor.document, def.path))) continue;
      // Changed: an alias still reads the new value only where a rewrite writes it as an alias or writes it out itself.
      const stale = readers.find((use) => {
        if (aliasUses.has(`${file.source}\0${use.start}`)) return false;
        const holder = containing({ file: anchor.source, document: anchor.document, path: use.path });
        // No rewrite at or beneath it: it reads the value as it was written.
        if (!holder) return !anchorPrefixes.has(keyOfPath(anchor.source, anchor.document, use.path));
        if (holder.skip) return false;
        const other = writtenOf.get(holder);
        return other === undefined || isCovered(other.covered, use.start);
      });
      if (stale) {
        lateFailures.set(anchor, `${here} defines \`&${def.name}\`, which \`*${def.name}\` at ${place(file, stale.start)} reads, and this rewrite changes what it holds there. Write the value out in place of the alias, then run again.`);
      }
    }
  }

  // A rewrite must leave valid YAML, and a hand-over is written whole or not at
  // all: a failure withdraws the rest of its group, which can fail a parse
  // check again, so both run to a fixpoint.
  const surviving = () => written.filter((item) => !lateFailures.has(item.anchor));
  for (let changed = true; changed; ) {
    changed = false;
    for (const { head, group } of intactGroups) {
      const failedMember = group.find((a) => lateFailures.has(a));
      if (!failedMember) continue;
      for (const a of group) {
        if (lateFailures.has(a)) continue;
        lateFailures.set(a, `${head} ${lateFailures.get(failedMember)}`);
        changed = true;
      }
    }
    const byFile = new Map<string, typeof written>();
    for (const item of surviving()) {
      const list = byFile.get(item.anchor.source) ?? [];
      list.push(item);
      byFile.set(item.anchor.source, list);
    }
    for (const [source, items] of byFile) {
      const file = files.get(source)!;
      const apply = (list: typeof written): string => {
        const parts: string[] = [];
        let at = 0;
        for (const item of [...list].sort((a, b) => a.edit.start - b.edit.start)) {
          parts.push(file.text.slice(at, item.edit.start), item.edit.newText);
          at = item.edit.end;
        }
        parts.push(file.text.slice(at));
        return parts.join("");
      };
      const whole = readBack(file, apply(items), items);
      if (whole === undefined) continue;
      for (const item of whole === "invalid" ? items : whole) {
        const alone = whole === "invalid" ? readBack(file, apply([item]), [item]) : "differs";
        if (alone === undefined) continue;
        const where = `${place(file, item.edit.start)} (${pointerOf(item.anchor.path)})`;
        lateFailures.set(
          item.anchor,
          alone === "invalid"
            ? `${where} could not be rendered as valid YAML. Fix it by hand.`
            : `${where} would not read back as the value the migration produced. Fix it by hand.`,
        );
        changed = true;
      }
    }
  }
  for (const [anchor, reason] of lateFailures) failAnchor(anchor, reason);
  const byFile = new Map<string, typeof written>();
  for (const item of surviving()) {
    const list = byFile.get(item.anchor.source) ?? [];
    list.push(item);
    byFile.set(item.anchor.source, list);
  }
  for (const [source, items] of byFile) {
    const file = files.get(source)!;
    edits.set(source, items.map((g) => g.edit));
    for (const item of items) {
      dropped.push(...item.dropped);
      for (const m of item.anchor.migrations) {
        const { line, column } = lineColumn(file.text, item.edit.start);
        rewrites.push({ migration: m.code, module: m.module, source, path: pointerOf(item.anchor.path), line, column });
      }
    }
  }
  return { edits, rewrites, unwritable, droppedComments: dropped };
}

function columnOfCollection(text: string, node: YAMLMap | YAMLSeq): number {
  const first = node.items[0] as unknown;
  let offset: number;
  if (isMap(node)) offset = ((first as { key: Scalar }).key.range ?? [0])[0]!;
  else {
    offset = dashOf(text, first as Node);
  }
  return offset - (text.lastIndexOf("\n", offset - 1) + 1);
}

/** Every pointer a converged node reads: the nodes it moves and the ones it is a changed copy of. */
function pointers(node: MigrationRecordNode, out: MigrationTreePointer[] = []): MigrationTreePointer[] {
  if ("from" in node) out.push(node.from);
  else if ("list" in node) {
    if (node.origin) out.push(node.origin);
    for (const child of node.list) pointers(child, out);
  } else if ("map" in node) {
    if (node.origin) out.push(node.origin);
    for (const child of Object.values(node.map)) pointers(child, out);
  }
  return out;
}

/** The nodes of the original trees a converged node holds changed copies of. */
function composedOrigins(node: MigrationRecordNode, out: MigrationTreePointer[] = []): MigrationTreePointer[] {
  if ("list" in node) {
    if (node.origin) out.push(node.origin);
    for (const child of node.list) composedOrigins(child, out);
  } else if ("map" in node) {
    if (node.origin) out.push(node.origin);
    for (const child of Object.values(node.map)) composedOrigins(child, out);
  }
  return out;
}

/** `ranges` sorted and joined where they touch. */
function mergedRanges(ranges: readonly Keep[]): Keep[] {
  const out: Keep[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = out[out.length - 1];
    if (last && range.start <= last.end) out[out.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    else out.push(range);
  }
  return out;
}

/** Whether `offset` lies in one of the merged `ranges`. */
function isCovered(ranges: readonly Keep[], offset: number): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const range = ranges[mid]!;
    if (offset < range.start) high = mid - 1;
    else if (offset >= range.end) low = mid + 1;
    else return true;
  }
  return false;
}

/** The comments of `sorted` (by offset) in `[start, end)`. */
function commentsWithin<T extends { offset: number }>(sorted: readonly T[], start: number, end: number): T[] {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid]!.offset < start) low = mid + 1;
    else high = mid;
  }
  const out: T[] = [];
  for (let i = low; i < sorted.length && sorted[i]!.offset < end; i++) out.push(sorted[i]!);
  return out;
}

/**
 * Whether two parsed values are the same: maps by their keys in any order, lists by position, and a
 * tagged value by what its author wrote — engine and text — never by what a pass added to it.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (isTaggedSentinel(a) || isTaggedSentinel(b)) return isTaggedSentinel(a) && isTaggedSentinel(b) && a.engine === b.engine && a.source === b.source;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return typeof a === "number" && Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((item, i) => sameValue(item, (b as unknown[])[i]));
  const left = Object.keys(a as object);
  const right = Object.keys(b as object);
  return left.length === right.length && left.every((key) => Object.hasOwn(b as object, key) && sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function valueIn(document: unknown, path: Path): unknown {
  let at = document;
  for (const segment of path) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string | number, unknown>)[segment];
  }
  return at;
}

/**
 * Reads `text`, the file with `items` written, back: `"invalid"` when it does not
 * parse, the items whose value is not the one the migration produced, or
 * undefined when every one is.
 */
function readBack<T extends { anchor: { document: number; path: Path } }>(file: LoadedFile, text: string, items: readonly T[]): "invalid" | T[] | undefined {
  const parsed = parseYamlText(text);
  if (parsed.documents.some((doc) => doc.errors.length > 0)) return "invalid";
  const scans = new Map<number, DocumentAnchors>();
  const scanOf = (document: number): DocumentAnchors => scans.get(document) ?? (scans.set(document, anchorsOf(file, document)), scans.get(document)!);
  const reads = (document: number, path: Path): boolean => sameValue(valueIn(parsed.manifests[document], path), valueIn(file.manifests[document], path));
  // What an alias reads of the value written must be that value too.
  const differing = items.filter(({ anchor }) => {
    if (!reads(anchor.document, anchor.path)) return true;
    const scan = scanOf(anchor.document);
    return scan.uses.some((use) => {
      const def = scan.defs.get(use.name);
      return def !== undefined && startsWith(def.path, anchor.path) && !reads(anchor.document, use.path);
    });
  });
  return differing.length > 0 ? differing : undefined;
}
