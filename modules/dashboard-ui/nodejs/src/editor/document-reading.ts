import { Composer, CST, isAlias, isCollection, isMap, isScalar, Lexer, Parser, stringify, type Alias, type Document, type Node, type ScalarTag, type YAMLMap } from "yaml";
import { Expression } from "./document-writer.js";
import { holesIn } from "./interpolation-holes.js";

/** What is followed of a text: what a server reads of a stored document, so that none it refuses for its size stops the page either. An alias counts at each place it stands. */
export const READ_LIMITS = {
  /** Of the text itself, then of the keys, texts and expressions it holds. */
  bytes: 262_144,
  /** Items of lists and members of mappings. */
  values: 30_000,
  /** Each `!cel`, and each hole of an `!interpolate`. */
  expressions: 5_000,
  /** Lists and mappings in one another. */
  levels: 100,
} as const;

/** Why a text is no document. */
export class DocumentError extends Error {
  constructor(
    message: string,
    readonly line?: number,
    /** It is more than is followed, whatever it says. */
    readonly tooMuch = false,
  ) {
    super(message);
  }
}

const tooMuch = (message: string): DocumentError => new DocumentError(message, undefined, true);

/** Every tag a document may hold is an expression; no other is resolved. */
const TAGS: ScalarTag[] = ["cel", "interpolate", "literal", "ref"].map((tag) => ({ tag: `!${tag}`, resolve: (source) => new Expression(tag, source), identify: (value) => value instanceof Expression && value.tag === tag, stringify: (item) => JSON.stringify((item.value as Expression).source) }));

/** As the server reads one: YAML 1.2 with `<<` a key as any other, whatever a `%YAML` line or a `!!merge` tag says. */
const AS_WRITTEN = { schema: "core", merge: false, resolveKnownTags: false, customTags: TAGS, logLevel: "silent", keepSourceTokens: true } as const;

/** How many UTF-8 bytes a text takes, as far as it matters whether they are too many. */
const bytesOf = (text: string): number => (text.length > READ_LIMITS.bytes ? text.length : new TextEncoder().encode(text).length);

/** The one document a text holds, undefined for an empty text. Throws a {@link DocumentError} for a mistake or for several, saying what was `wanted`. */
export function onlyDocument(text: string, wanted: string): Document.Parsed | undefined {
  const parser = new Parser();
  const tokens: CST.Token[] = [];
  for (const lexeme of new Lexer().lex(text)) {
    tokens.push(...parser.next(lexeme));
    // The document and a scalar stand there beside the lists and mappings.
    if (parser.stack.length > READ_LIMITS.levels + 2) throw tooMuch(PAST.levels);
  }
  tokens.push(...parser.end());
  // A key written twice is told by `valueOf`: the composer compares each key of a mapping with every other.
  const documents = [...new Composer({ ...AS_WRITTEN, uniqueKeys: false }).compose(tokens)] as Document.Parsed[];
  if (documents.length > 1) throw new DocumentError(wanted);
  const [document] = documents;
  const error = document?.errors[0];
  if (error) throw new DocumentError(error.message, lineAt(text, error.pos[0]));
  return document;
}

const lineAt = (text: string, offset: number): number => text.slice(0, offset).split("\n").length;

/**
 * The value a document holds, which `text` writes. Throws a {@link DocumentError}
 * for a key written twice, for an alias that names nothing or stands within its
 * own anchor, and at the first bound passed. How much it holds is no matter
 * where it is not `bounded`.
 */
export const valueOf = (document: Document.Parsed, text: string, bounded = true): unknown => new Conversion(text, bounded).read(document.contents, 1);

type Measure = "bytes" | "values" | "expressions";
const PAST: Readonly<Record<Measure | "levels", string>> = {
  bytes: `larger than ${READ_LIMITS.bytes / 1024} KiB`,
  values: `more than ${READ_LIMITS.values} values`,
  expressions: `more than ${READ_LIMITS.expressions} expressions`,
  levels: `nested deeper than ${READ_LIMITS.levels} levels`,
};

/** The latest value under the name of an anchor, and what it measures once it is read. */
interface Anchored {
  value?: unknown;
  measured?: Readonly<Record<Measure, number>> & { readonly levels: number };
}

/**
 * One walk of a document, whatever its aliases stand for: an anchor is held
 * under its name, and an alias adds what it measures without it being read again.
 */
class Conversion {
  private readonly anchors = new Map<string, Anchored>();
  private counted: Record<Measure, number> = { bytes: 0, values: 0, expressions: 0 };
  /** How many lists and mappings in one another the value read last is. */
  private levels = 0;

  constructor(
    private readonly text: string,
    private readonly bounded: boolean,
  ) {}

  /** The value of a node, a list or mapping standing in `level - 1` others. */
  read(node: unknown, level: number): unknown {
    this.levels = 0;
    if (isAlias(node)) return this.named(node, level);
    if (!isScalar(node) && !isCollection(node)) return node;
    const { anchor } = node;
    if (!anchor) return this.content(node, level);
    const anchored: Anchored = {};
    this.anchors.set(anchor, anchored);
    const { bytes, values, expressions } = this.counted;
    anchored.value = this.content(node, level);
    anchored.measured = { bytes: this.counted.bytes - bytes, values: this.counted.values - values, expressions: this.counted.expressions - expressions, levels: this.levels };
    return anchored.value;
  }

  private count(measure: Measure, more: number): void {
    this.counted[measure] += more;
    if (this.bounded && this.counted[measure] > READ_LIMITS[measure]) throw tooMuch(PAST[measure]);
  }

  private named(alias: Alias, level: number): unknown {
    const anchored = this.anchors.get(alias.source);
    if (!anchored) throw this.mistake(`Unresolved alias (the anchor must be set before the alias): ${alias.source}`, alias);
    const { measured } = anchored;
    if (!measured) throw this.mistake("an alias stands within the value it names", alias);
    this.count("bytes", measured.bytes);
    this.count("values", measured.values);
    this.count("expressions", measured.expressions);
    if (level - 1 + measured.levels > READ_LIMITS.levels) throw tooMuch(PAST.levels);
    this.levels = measured.levels;
    return anchored.value;
  }

  private content(node: Node, level: number): unknown {
    if (isScalar(node)) {
      const { value } = node;
      if (value instanceof Expression) {
        this.count("bytes", bytesOf(value.source));
        this.count("expressions", value.tag === "cel" ? 1 : value.tag === "interpolate" ? holesIn(value.source) : 0);
      } else if (typeof value === "string") this.count("bytes", bytesOf(value));
      return value;
    }
    if (!isCollection(node)) return node;
    if (level > READ_LIMITS.levels) throw tooMuch(PAST.levels);
    let levels = 0;
    const member = (each: unknown): unknown => {
      this.count("values", 1);
      const value = this.read(each, level + 1);
      levels = Math.max(levels, this.levels);
      return value;
    };
    const held = isMap(node) ? this.mapping(node, member) : node.items.map(member);
    this.levels = levels + 1;
    return held;
  }

  private mapping({ items }: YAMLMap, member: (value: unknown) => unknown): Record<string, unknown> {
    const held: Record<string, unknown> = {};
    const written = new Set<unknown>();
    for (const { key, value } of items) {
      const each = isScalar(key) ? key.value : key;
      if (written.has(each)) throw this.mistake(`the key ${JSON.stringify(each)} is written twice`, key);
      written.add(each);
      const name = this.nameOf(key);
      this.count("bytes", bytesOf(name));
      // A member of an object's own, whatever it is called.
      Object.defineProperty(held, name, { value: member(value), writable: true, enumerable: true, configurable: true });
    }
    return held;
  }

  /** What a member is held under, measured by its words whatever they are written as. */
  private nameOf(key: unknown): string {
    const { counted } = this;
    this.counted = { ...counted };
    const name = this.read(key, 1);
    this.counted = counted;
    if (name === null || name === undefined) return "";
    if (typeof name !== "object") return String(name);
    return stringify(key, { customTags: TAGS, collectionStyle: "flow", verifyAliasOrder: false }).trimEnd();
  }

  private mistake(message: string, at: unknown): DocumentError {
    const range = (at as { range?: readonly number[] | null } | null)?.range;
    return new DocumentError(message, range ? lineAt(this.text, range[0]!) : undefined);
  }
}

/** Refuses a text larger than is read at all, before any of it is. */
export function checkSize(text: string): void {
  if (bytesOf(text) > READ_LIMITS.bytes) throw tooMuch(PAST.bytes);
}

/** How many comments a text holds. */
export function commentsIn(text: string): number {
  if (!text.includes("#")) return 0;
  let [count, before] = [0, ""];
  for (const token of new Lexer().lex(text)) {
    // What follows a scalar's mark is its own words, whatever they begin with.
    if (token.startsWith("#") && before !== CST.SCALAR) count += 1;
    before = token;
  }
  return count;
}
