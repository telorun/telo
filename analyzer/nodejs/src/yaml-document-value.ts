/**
 * The value a composed YAML document holds — the one conversion a manifest file
 * and a stored document share, in one walk of the document.
 *
 * Each anchor is held under its name with its latest value, so an alias is
 * answered without looking for its anchor; what an anchored value measures is
 * known when it closes, so an alias adds it without the value being walked
 * again. The cost is the text's, whatever its aliases stand for.
 *
 * Twin: `templating/rust/src/yaml_tags.rs` (`document_to_json`).
 *
 * Browser-safe.
 */
import {
  defaultCustomTags,
  EXPANSION_MARKER,
  interpolateEngine,
  isExpansionTag,
  isTaggedSentinel,
  literalEngine,
  CEL_ENGINE,
  readInterpolationHoles,
  REF_ENGINE,
} from "@telorun/templating";
import { isAlias, isMap, isPair, isScalar, isSeq, stringify, type Alias, type Document, type Node, type Scalar, type YAMLMap, type YAMLSeq } from "yaml";
import { setOwnProperty } from "./own-property.js";
import { MAX_VALUE_DEPTH } from "./value-depth.js";

/** How far a document's aliases may multiply its data before it is refused
 *  (`aliasLimit`). One bound with the Rust composer's `MAX_ALIAS_COUNT`
 *  (`templating/rust/src/yaml_tags.rs`); the two change together. */
const MAX_ALIAS_COUNT = 100;

/** Why a document's aliases stand for nothing, and the alias told. */
export interface AliasFailure {
  readonly kind: "selfContainingAlias" | "unresolvedAlias" | "aliasLimit";
  readonly node: Alias;
}

/** What a stored document is measured by, an alias counted at each place it stands. */
export type StoredMeasure = "bytes" | "values" | "expressions";

/** The most a stored document may hold of each. */
export type StoredBounds = Readonly<Record<StoredMeasure, number>>;

/** A value written behind a tag, as a stored document's reader hands it over:
 *  `source` is absent under a tag no stored document may hold, whose content is
 *  left out. `engine` is the tag without its leading `!`. */
export interface StoredTag {
  readonly __tagged: true;
  readonly engine: string;
  readonly source?: string;
}

/** A value read of a manifest file, or why its aliases stand for nothing. */
export type FileValue = { readonly value: unknown } | { readonly failure: AliasFailure };

/** A stored document's value; why its aliases stand for nothing; or the first
 *  bound it passes, `levels` being how deep it nests. */
export type StoredValue = FileValue | { readonly past: StoredMeasure | "levels" };

/** `doc` as a manifest file holds it: a tagged value as its engine's sentinel, an
 *  expansion tag's mapping with its marker first, an alias the value it names. */
export function fileValueOf(doc: Document): FileValue {
  const walk = new DocumentWalk(undefined);
  const value = walk.root(doc.contents);
  return walk.failure ? { failure: walk.failure } : { value };
}

/** `doc` as a stored document holds it, refused at the first of `bounds` it
 *  passes: an expression, a `!literal` or a `!ref` as its tag and text, any other
 *  tag as the tag alone, and each alias a copy of its own. */
export function storedValueOf(doc: Document, bounds: StoredBounds): StoredValue {
  const walk = new DocumentWalk(bounds);
  const value = walk.root(doc.contents);
  if (walk.failure) return { failure: walk.failure };
  return walk.past ? { past: walk.past } : { value };
}

/** Whether `value` is a stored document's value behind a tag. */
export function isStoredTag(value: unknown): value is StoredTag {
  return value !== null && typeof value === "object" && (value as StoredTag).__tagged === true && typeof (value as StoredTag).engine === "string";
}

let visitObserver: (() => void) | undefined;

/** Observe, until the returned function is called, every node or value a
 *  conversion looks at. */
export function observeValueVisits(listener: () => void): () => void {
  visitObserver = listener;
  return () => {
    if (visitObserver === listener) visitObserver = undefined;
  };
}

/** The UTF-8 length of `text`. */
export function utf8Length(text: string): number {
  let bytes = text.length;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) continue;
    if (unit < 0x800) bytes += 1;
    else if (unit >= 0xd800 && unit <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      bytes += 2;
      i++;
    } else bytes += 2;
  }
  return bytes;
}

/** What a value read so far measures. */
interface Size {
  bytes: number;
  values: number;
  expressions: number;
}

/** The latest value under an anchor's name. */
interface Anchored {
  readonly node: Node;
  /** Whether its value is still being read, so an alias to it stands inside it. */
  open: boolean;
  value: unknown;
  size: Size;
  levels: number;
  /** How often it stands in the document, itself included. */
  uses: number;
  /** The largest multiplication its own aliases make, once asked for. */
  factor?: number;
}

const CORE = "tag:yaml.org,2002:";
const PLAIN_SCALAR_TAGS: ReadonlySet<string> = new Set(["str", "int", "float", "bool", "null"].map((name) => CORE + name));
/** The engines whose text a stored document's value keeps; a `!ref` is refused
 *  where it stands, so its text is what names it. */
export const STORED_ENGINES: ReadonlySet<string> = new Set([CEL_ENGINE, interpolateEngine.name, literalEngine.name, REF_ENGINE]);

class DocumentWalk {
  failure: AliasFailure | undefined;
  past: StoredMeasure | "levels" | undefined;

  private readonly anchors = new Map<string, Anchored>();
  /** What each alias read stands for. */
  private readonly named = new WeakMap<Alias, Anchored>();
  private size: Size = { bytes: 0, values: 0, expressions: 0 };
  /** How many levels the value read last nests. */
  private levels = 0;

  constructor(private readonly bounds: StoredBounds | undefined) {}

  root(contents: unknown): unknown {
    return this.read(contents, 1);
  }

  /** Whether values are still made: once something is refused, the rest is read
   *  only for the alias failure told before it. */
  private get making(): boolean {
    return !this.failure && !this.past;
  }

  private count(measure: StoredMeasure, more: number): void {
    if (!this.bounds) return;
    this.size[measure] += more;
    if (!this.past && this.size[measure] > this.bounds[measure]) this.past = measure;
  }

  private nests(levels: number): void {
    if (this.bounds && !this.past && levels > MAX_VALUE_DEPTH) this.past = "levels";
  }

  /** The value at `node`, whose root stands at level `level`. */
  private read(node: unknown, level: number): unknown {
    visitObserver?.();
    this.levels = 0;
    if (this.failure?.kind === "selfContainingAlias") return undefined;
    if (isAlias(node)) return this.alias(node, level);
    if (!isScalar(node) && !isMap(node) && !isSeq(node)) return node;
    const { anchor } = node;
    if (!anchor) return this.content(node, level);
    const before = { ...this.size };
    const anchored: Anchored = { node, open: true, value: undefined, size: before, levels: 0, uses: 1 };
    this.anchors.set(anchor, anchored);
    const value = this.content(node, level, anchored);
    anchored.open = false;
    anchored.levels = this.levels;
    anchored.size = {
      bytes: this.size.bytes - before.bytes,
      values: this.size.values - before.values,
      expressions: this.size.expressions - before.expressions,
    };
    return value;
  }

  /** What an alias stands for: the value itself in a file, a copy in a stored
   *  document, whose reader fills and rewrites each place alone. */
  private alias(node: Alias, level: number): unknown {
    const anchored = this.anchors.get(node.source);
    if (anchored?.open) {
      this.failure = { kind: "selfContainingAlias", node };
      return undefined;
    }
    if (this.failure) return undefined;
    if (!anchored) {
      this.failure = { kind: "unresolvedAlias", node };
      return undefined;
    }
    this.named.set(node, anchored);
    anchored.uses += 1;
    anchored.factor ??= this.factorOf(anchored.node);
    if (anchored.uses * anchored.factor > MAX_ALIAS_COUNT) {
      this.failure = { kind: "aliasLimit", node };
      return undefined;
    }
    if (!this.bounds) return anchored.value;
    for (const measure of ["bytes", "values", "expressions"] as const) this.count(measure, anchored.size[measure]);
    this.levels = anchored.levels;
    this.nests(level - 1 + anchored.levels);
    return this.making ? copyOf(anchored.value) : undefined;
  }

  /** The largest multiplication anywhere beneath `node`: an alias its anchor's
   *  uses times its own factor, a scalar 1, a collection the largest it holds. */
  private factorOf(node: unknown): number {
    visitObserver?.();
    if (isAlias(node)) {
      const anchored = this.named.get(node);
      return anchored ? anchored.uses * (anchored.factor ?? 0) : 0;
    }
    if (isMap(node) || isSeq(node)) return (node.items as unknown[]).reduce<number>((most, item) => Math.max(most, this.factorOf(item)), 0);
    if (isPair(node)) return Math.max(this.factorOf(node.key), this.factorOf(node.value));
    return 1;
  }

  private content(node: Scalar | YAMLMap | YAMLSeq, level: number, anchored?: Anchored): unknown {
    const hold = (value: unknown): unknown => {
      if (anchored) anchored.value = value;
      return value;
    };
    if (isScalar(node)) return hold(this.scalar(node, level));
    if (!this.bounds) return this.collection(node, level, hold);
    const tag = storedTagOf(node);
    this.nests(level);
    const value = this.collection(node, level, () => undefined);
    if (tag === undefined) {
      // A mapping written as a tagged value loads as is one to every reader.
      if (isTaggedSentinel(value)) this.count("expressions", expressionsOf(value.engine, value.source));
      return hold(value);
    }
    this.levels = 1;
    return hold({ __tagged: true, engine: tag } satisfies StoredTag);
  }

  private scalar(node: Scalar, level: number): unknown {
    const { value } = node;
    if (this.bounds) {
      const tag = storedTagOf(node);
      if (tag !== undefined || isTaggedSentinel(value)) {
        this.levels = 1;
        this.nests(level);
        this.count("bytes", utf8Length(isTaggedSentinel(value) ? value.source : (node.source ?? "")));
        if (tag !== undefined || !isTaggedSentinel(value)) return { __tagged: true, engine: tag! } satisfies StoredTag;
        this.count("expressions", expressionsOf(value.engine, value.source));
        return { __tagged: true, engine: value.engine, source: value.source } satisfies StoredTag;
      }
      if (typeof value === "string") this.count("bytes", utf8Length(value));
    }
    if (typeof value === "bigint") return Number(value);
    // A value of YAML's own binary and timestamp tags, as JSON holds it.
    const { toJSON } = (value ?? {}) as { toJSON?: unknown };
    return typeof toJSON === "function" ? toJSON.call(value) : value;
  }

  /** The list or mapping of `node`, each member read as it is met; `hold` is
   *  handed the container an alias to it stands for. */
  private collection(node: YAMLMap | YAMLSeq, level: number, hold: (value: unknown) => void): unknown {
    const type = (node.constructor as { readonly tag?: string }).tag;
    let levels = 0;
    const member = (value: unknown): unknown => {
      this.count("values", 1);
      const read = this.read(value, level + 1);
      levels = Math.max(levels, this.levels);
      return read;
    };
    let out: unknown;
    if (isMap(node)) {
      if (type === `${CORE}set`) {
        const set = new Set<unknown>();
        hold((out = set));
        for (const { key } of node.items) set.add(member(key));
      } else {
        const map: Record<string, unknown> = {};
        const tag = node.tag?.startsWith("!") ? node.tag.slice(1) : undefined;
        hold(map);
        for (const { key, value } of node.items) this.entry(map, key, () => member(value));
        out = isExpansionTag(tag) && !this.bounds ? { [EXPANSION_MARKER]: tag, ...map } : map;
      }
    } else if (type === `${CORE}omap`) {
      const ordered = new Map<unknown, unknown>();
      hold((out = ordered));
      for (const item of node.items as unknown[]) {
        const key = member(isPair(item) ? item.key : item);
        ordered.set(key, isPair(item) ? member(item.value) : undefined);
      }
    } else {
      const list: unknown[] = [];
      hold((out = list));
      for (const item of node.items as unknown[]) {
        if (!isPair(item)) {
          list.push(member(item));
          continue;
        }
        const pair: Record<string, unknown> = {};
        this.entry(pair, item.key, () => member(item.value));
        list.push(pair);
      }
    }
    this.levels = levels + 1;
    return out;
  }

  /** Reads one entry of a mapping, its key first. */
  private entry(map: Record<string, unknown>, key: unknown, value: () => unknown): void {
    const before = this.size;
    this.size = { ...before };
    const read = this.read(key, 1);
    // A key measures its text, whatever it is written as.
    this.size = before;
    const tag = this.bounds ? storedKeyTagOf(key) : undefined;
    const name = !this.making ? "" : tag !== undefined && isScalar(key) ? (key.source ?? "") : keyText(key, read);
    this.count("bytes", utf8Length(name));
    let held = value();
    if (!this.making) return;
    // A key is text, so a tag on one is told at the entry it names.
    if (tag !== undefined) held = { __tagged: true, engine: tag } satisfies StoredTag;
    if (name in map) setOwnProperty(map, name, held);
    else map[name] = held;
  }
}

/** The tag `node` stands behind where a stored document may not hold it, without
 *  its leading `!`; undefined for plain data and the tags it may. */
function storedTagOf(node: Scalar | YAMLMap | YAMLSeq): string | undefined {
  const { tag } = node;
  if (!tag || tag === "!") return undefined;
  if (tag.startsWith("!")) {
    const name = tag.slice(1);
    return isScalar(node) && isTaggedSentinel(node.value) && STORED_ENGINES.has(name) ? undefined : name;
  }
  if (isScalar(node) ? PLAIN_SCALAR_TAGS.has(tag) : tag === CORE + (isMap(node) ? "map" : "seq")) return undefined;
  return tag.startsWith(CORE) ? `!${tag.slice(CORE.length)}` : tag;
}

/** The tag a mapping's key stands behind, where it is more than plain data. */
function storedKeyTagOf(key: unknown): string | undefined {
  if (isScalar(key) && isTaggedSentinel(key.value)) return key.value.engine;
  return isScalar(key) || isMap(key) || isSeq(key) ? storedTagOf(key) : undefined;
}

/** How many expressions a tagged text is: one for a `!cel`, one a hole for text. */
function expressionsOf(engine: string, source: string): number {
  if (engine === CEL_ENGINE) return 1;
  if (engine !== interpolateEngine.name) return 0;
  const holes = readInterpolationHoles(source);
  return holes.ok ? holes.holes.length : 1;
}

/** A mapping's key as the text it is held under: a list or a mapping as written,
 *  less its own tag and anchor. */
function keyText(node: unknown, value: unknown): string {
  if (value === null) return "";
  if (typeof value !== "object") return String(value);
  if (isAlias(node)) return `*${node.source}`;
  if (!isMap(node) && !isSeq(node)) return String(isScalar(node) ? node.value : value);
  const bare = Object.assign(Object.create(Object.getPrototypeOf(node) as object), node, { anchor: undefined, tag: undefined }) as Node;
  return stringify(bare, { customTags: defaultCustomTags(), collectionStyle: "flow", verifyAliasOrder: false }).replace(/\n$/, "");
}

function copyOf(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  visitObserver?.();
  if (Array.isArray(value)) return value.map(copyOf);
  const out: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value)) {
    if (key in out) setOwnProperty(out, key, copyOf(member));
    else out[key] = copyOf(member);
  }
  return out;
}
