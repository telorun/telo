import { defaultCustomTags, isTaggedSentinel } from "@telorun/templating";
import { Composer, isMap, isPair, isScalar, isSeq, Lexer, LineCounter, Parser, Scalar, YAMLParseError, type CST, type Document, type Node, type ScalarTag } from "yaml";
import { buildCelSegments, type CelSegment } from "./cel-ast.js";
import { MAX_VALUE_DEPTH } from "./value-depth.js";

/** Read-only YAML node model owned by the analyzer — the shared, browser-safe
 *  structural source of truth for every IDE feature. Ranges are `[start, end]`
 *  in byte offsets (yaml's value-end, so a range spans exactly the node's own
 *  text, not the trailing newline). `yaml` is an internal implementation
 *  detail behind `parseToAst`; no consumer imports it to read structure. */
export type AstNode = AstMap | AstSeq | AstScalar;

export interface AstMap {
  kind: "map";
  range: [number, number];
  /** The mapping's tag when present (`!if`, `!switch`, `!for-each`). */
  tag?: string;
  entries: AstPair[];
}

export interface AstSeq {
  kind: "seq";
  range: [number, number];
  items: AstNode[];
}

export interface AstScalar {
  kind: "scalar";
  range: [number, number];
  /** Resolved scalar value — a `TaggedSentinel` for `!cel` / `!ref` scalars. */
  value: unknown;
  /** The scalar's tag when present (`!cel`, `!ref`, …). */
  tag?: string;
  /** The embedded CEL regions (lazy — nothing parses CEL until called). */
  celSegments(): CelSegment[];
}

export interface AstPair {
  key: AstNode;
  value?: AstNode;
}

export interface AstDocument {
  root?: AstNode;
  /** Full document span `[start, end]` — used to select the `---` document a
   *  cursor offset falls in. */
  range: [number, number];
}

/** Parse `text` into the read-only AST. Wraps {@link parseManifestDocuments} and
 *  adapts each `yaml` tree into a thin `AstNode` view — CEL parsing stays deferred
 *  to `celSegments().ast()`. */
export function parseToAst(text: string): AstDocument[] {
  return parseManifestDocuments(text).map((doc) => documentToAst(doc, text));
}

/** How many open lists and mappings a text is read into: past what the value depth
 *  admits however its levels are counted, and far from where composing, which calls
 *  itself once a level, runs out of stack. One bound with the Rust composer's
 *  `MAX_OPEN_COLLECTIONS` (`templating/rust/src/yaml_composer.rs`); the two change
 *  together. */
const MAX_OPEN_COLLECTIONS = 4 * MAX_VALUE_DEPTH;

const NESTED_PAST_READING = "Nested past what a manifest is read to";

/** Whether `error` is the document's own nesting, past which nothing is read. */
export const isNestedPastReading = (error: { readonly code: string; readonly message: string }): boolean =>
  error.code === "RESOURCE_EXHAUSTION" && error.message === NESTED_PAST_READING;

const unreadFrom = (offset: number, why: string) => new YAMLParseError([offset, offset + 1], "RESOURCE_EXHAUSTION", why);

/** The documents of `text` a manifest reader indexes: as `parseAllDocuments` reads
 *  them with the repo's custom tags (`!cel` / `!ref`), less every span holding
 *  nothing — no `---` marker, no node and no error, which a leading `...` makes
 *  `yaml` yield. Both loaders drop such a span before documents are indexed, so a
 *  document's index is the same in every host.
 *
 *  Nesting is measured while the text is read, before it is composed: a document
 *  past the bound holds nothing but that error, at the collection past it, and is
 *  the last one read. So is one whose text the lexer itself runs out of stack on, a
 *  value behind thousands of tags or anchors. */
export function parseManifestDocuments(text: string): Document[] {
  const documents = readDocuments(text);
  const read = documents.some((doc) => doc.contents !== null && repeatsKey(doc.contents)) ? readRepeatedKeys(text) : documents;
  return read.filter((doc) => !isEmptySpan(doc));
}

/** What tells two keys of one mapping apart, as `yaml` compares them: a scalar by its
 *  value, anything else by itself. */
const keyIdentity = (key: unknown): unknown => {
  if (!isScalar(key)) return key;
  return Number.isNaN(key.value) ? key : key.value;
};

function repeatsKey(node: Node): boolean {
  const pending: unknown[] = [node];
  while (pending.length > 0) {
    const at = pending.pop();
    if (isSeq(at)) {
      for (const item of at.items) pending.push(item);
    } else if (isMap(at)) {
      if (at.items.length > 1 && new Set(at.items.map(({ key }) => keyIdentity(key))).size < at.items.length) return true;
      for (const { key, value } of at.items) pending.push(key, value);
    } else if (isPair(at)) {
      // What `!!omap` and `!!pairs` hold: a pair of its own for each item.
      pending.push(at.key, at.value);
    }
  }
  return false;
}

/** The documents of a text in which some mapping repeats a key, each repeated key told
 *  where `yaml` tells it. Left to itself it compares each key with every one before it;
 *  here its first comparison of a key is answered `equal`, which ends them, and what it
 *  then says of a key that repeats none is dropped. */
function readRepeatedKeys(text: string): Document[] {
  const keys = new WeakMap<object, Set<unknown>>();
  const repeats: boolean[] = [];
  const documents = readDocuments(text, (first, key) => {
    let written = keys.get(first as object);
    if (!written) keys.set(first as object, (written = new Set([keyIdentity(first)])));
    const identity = keyIdentity(key);
    repeats.push(written.has(identity));
    written.add(identity);
    return true;
  });
  let told = 0;
  for (const doc of documents) doc.errors = doc.errors.filter((error) => error.code !== "DUPLICATE_KEY" || repeats[told++]!);
  return documents;
}

/** `<<` names nothing but itself, tagged or not: a merge copies its sources at each
 *  level, so a few hundred bytes of them hold more than can be read. */
const PLAIN_MERGE_KEY: ScalarTag = { tag: "tag:yaml.org,2002:merge", resolve: (source) => source };

/** A document is read as YAML 1.2 whatever its `%YAML` directive says. */
const READ_AS_YAML_1_2 = {
  schema: "core",
  merge: false,
  resolveKnownTags: true,
  get customTags() {
    return [...defaultCustomTags(), PLAIN_MERGE_KEY];
  },
} as const;

/** Every span `text` holds as a document, keys compared by `sameKey` where given. */
function readDocuments(text: string, sameKey: false | ((first: unknown, key: unknown) => boolean) = false): Document[] {
  const lines = new LineCounter();
  lines.addNewLine(0);
  const parser = new Parser(lines.addNewLine);
  const composer = new Composer({ ...READ_AS_YAML_1_2, uniqueKeys: sameKey });
  const documents: Document[] = [];
  const compose = (tokens: Iterable<CST.Token>) => {
    for (const token of tokens) documents.push(...composer.next(token));
  };
  let unread: YAMLParseError | undefined;
  try {
    for (const lexeme of new Lexer().lex(text)) {
      compose(parser.next(lexeme));
      // The document stands beneath its collections, and a scalar being read above them.
      if (parser.stack.length - 1 <= MAX_OPEN_COLLECTIONS) continue;
      const innermost = parser.stack[parser.stack.length - 1]!;
      if (!("items" in innermost)) continue;
      unread = unreadFrom(innermost.offset, NESTED_PAST_READING);
      break;
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    unread = unreadFrom(parser.offset, error.message);
  }
  // The document as opened, holding none of what it nests.
  if (unread) compose([parser.stack[0] ?? { type: "document", offset: parser.offset, start: [] }]);
  else compose(parser.end());
  documents.push(...composer.end());
  if (unread) documents[documents.length - 1]!.errors = [unread];
  for (const doc of documents) {
    for (const error of [...doc.errors, ...doc.warnings]) {
      if (error.pos[0] !== -1) error.linePos = [lines.linePos(error.pos[0]), lines.linePos(error.pos[1])];
    }
  }
  return documents;
}

function isEmptySpan(doc: Document): boolean {
  const contents = doc.contents;
  return (
    !doc.directives?.docStart &&
    doc.errors.length === 0 &&
    isScalar(contents) &&
    contents.type === Scalar.PLAIN &&
    contents.source === "" &&
    !contents.tag &&
    !contents.anchor
  );
}

/** Adapt one already-parsed `yaml.Document` into an `AstDocument`. Lets a host
 *  that already parsed for analysis reuse that parse instead of re-parsing. */
export function documentToAst(doc: Document, text: string): AstDocument {
  const r = doc.range as [number, number, number] | null | undefined;
  return {
    root: doc.contents ? adaptNode(doc.contents, text) : undefined,
    range: r ? [r[0], r[2]] : [0, text.length],
  };
}

function nodeRange(node: Node): [number, number] {
  const r = node.range as [number, number, number] | null | undefined;
  return r ? [r[0], r[1]] : [0, 0];
}

function adaptNode(node: Node, text: string): AstNode | undefined {
  if (isMap(node)) {
    const entries: AstPair[] = [];
    for (const item of node.items) {
      const key = adaptNode(item.key as Node, text);
      if (!key) continue;
      const value = item.value != null ? adaptNode(item.value as Node, text) : undefined;
      entries.push({ key, value });
    }
    const tag = typeof node.tag === "string" ? node.tag : undefined;
    return { kind: "map", range: nodeRange(node), ...(tag ? { tag } : {}), entries };
  }
  if (isSeq(node)) {
    const items: AstNode[] = [];
    for (const item of node.items) {
      const adapted = adaptNode(item as Node, text);
      if (adapted) items.push(adapted);
    }
    return { kind: "seq", range: nodeRange(node), items };
  }
  if (isScalar(node)) {
    const range = nodeRange(node);
    const value = node.value;
    const tag = typeof node.tag === "string" ? node.tag : undefined;
    return {
      kind: "scalar",
      range,
      value,
      tag,
      celSegments: () =>
        buildCelSegments(
          text.slice(range[0], range[1]),
          range[0],
          tag,
          isTaggedSentinel(value) ? value.source : undefined,
          typeof node.type === "string" ? node.type : undefined,
        ),
    };
  }
  return undefined;
}
