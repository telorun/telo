import { DataValidator, isCompiledValue, NOOP_LOGGER, RuntimeError, TypeRule, type Logger } from "@telorun/sdk";
import type { ValidateFunction } from "ajv";
import * as AjvResolve from "ajv/dist/compile/resolve.js";
import standaloneCodeMod from "ajv/dist/standalone/index.js";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { publishCacheFileSync } from "./cache-entries.js";
import {
  ARRAY_APPLICATOR_KEYWORDS_VERSION,
  assertValueDepth,
  createAjv,
  isHoistedFragmentDefKey,
  isValidationOverflow,
  judgeSchemaFindings,
  ManifestRootSchema,
  SCHEMA_REFERENCE_COMPILE_VERSION,
  type SchemaAjv,
  schemaIssues,
  schemaNestingExceededMessage,
  SchemaNodeValidator,
  schemaWithTagsAsText,
  TELO_FORMATS,
  VALUE_TYPE_KEYWORD_VERSION,
  type AjvErrorLike,
  type SchemaIssue,
  type OwnValuePositions,
  type SchemaNodeFindings,
  type TeloFormatEntry,
  VALIDATION_UNFINISHED,
  valueTypeDefaultFiller,
  schemaIfJudgement,
  withReachedFragmentDefs,
} from "@telorun/analyzer";
import {
  CEL_SCALAR_FORMS,
  holdsSensitiveMember,
  PLAIN_ENCODINGS,
  plainScalar,
  VALUE_TYPES,
  X_TELO_TYPE,
} from "@telorun/sdk";
import { bigIntView, mergeFilledDefaults } from "./bigint-schema-view.js";
import { realmRequire } from "./controller-loaders/realm.js";
import { REDACTED } from "./instance-sensitive-paths.js";
import { readCacheKeyVersion, reportUndeterminableVersion } from "./runtime-versions.js";
import { formatAjvErrors } from "./manifest-schemas.js";
import { ruleCondition, stampRuleCallNames } from "./type-rule-condition.js";

/** Render a value for an error message without ever throwing — the offending
 *  data may be cyclic, and a throw here would REPLACE the validation failure
 *  with an unrelated error naming no field. An instance value is written in its
 *  type's plain encoding (an instant as RFC 3339, a duration as `"5400s"`, bytes
 *  as base64url, a URL as its text); one holding a member its type declares
 *  sensitive (a URL's password) is written as the censor, whoever built it
 *  (logging §14). */
export function describeValue(data: unknown): string {
  try {
    return JSON.stringify(data, describedValue) ?? String(data);
  } catch {
    return String(data);
  }
}

function describedValue(_key: string, held: unknown): unknown {
  if (holdsSensitiveMember(held)) return REDACTED;
  // A `uint`'s digits stay its own JSON form, which the kernel's BigInt writer gives.
  const plain = plainScalar(held);
  return plain === undefined || typeof plain === "bigint" ? held : plain;
}

/** A value its schema refuses, carrying the reduced, path-anchored issues the
 *  message was rendered from — so a caller answering someone outside Telo (an
 *  HTTP 400) can say where, not only what. */
export class SchemaValidationError extends RuntimeError {
  constructor(
    message: string,
    readonly issues: SchemaIssue[],
    /** The judged findings the issues were rendered from, each with the
     *  keyword's own params. */
    readonly findings: readonly AjvErrorLike[] = [],
  ) {
    super("ERR_RESOURCE_SCHEMA_VALIDATION_FAILED", message);
  }
}

/** `run`, which validates `place` of the declaration `label` names: where that nests
 *  past the engine's stack, a refusal saying so, since no value was judged. It carries
 *  a diagnostic, so a dispatch it leaves keeps its code. */
export function orNestingExceeded<T>(label: () => string, place: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (!isValidationOverflow(error)) throw error;
    const code = "ERR_SCHEMA_NESTING_EXCEEDED";
    const message = schemaNestingExceededMessage(label(), place, VALIDATION_UNFINISHED);
    throw new RuntimeError(code, message, [{ code, message }]);
  }
}
import {
  isTaggedSentinel,
} from "@telorun/templating";

/**
 * A validator instance of the named configuration (`createAjv`, `@telorun/analyzer`):
 * every Telo keyword, the formats, the schema pattern seam and the shared manifest
 * root.
 *
 * - `primary` stops at the first error and fills defaults: the one every
 *   validation runs on.
 * - `filling` is its failure-path twin, run to completion: every default the
 *   primary one would have filled had it not stopped.
 * - `locating` reports every error, each naming the schema node that raised it,
 *   and fills NO default: it also validates a union branch on its own, where a
 *   default the whole schema ignores would be applied and written.
 * - `standalone` is `primary` plus generated source: the cache writer's, never
 *   a validator anything runs on (the text it emits is loaded back).
 *
 * None of the others keeps generated source, which is the most of what a compiled
 * validator weighs.
 */
function createValidatorAjv(role: "primary" | "standalone" | "filling" | "locating"): SchemaAjv {
  return createAjv(role);
}

function registerOnce(ajv: SchemaAjv, name: string, schema: object): void {
  if (!ajv.getSchema(name)) ajv.addSchema(schema, name);
}

// AJV's standalone subpath is CJS — the default export shows up as either
// the function itself or `.default` depending on how the bundler/loader
// rewrites it. Normalise once.
const standaloneCode: (...args: any[]) => string =
  (standaloneCodeMod as any).default ?? (standaloneCodeMod as any);
const { getFullPath, normalizeId, resolveUrl } = ((AjvResolve as any).default ?? AjvResolve) as typeof AjvResolve;

/** How a standalone-compiled validator, read back off disk, gets the
 *  `ajv/dist/runtime/...`, `ajv-formats/...` and `@telorun/sdk` modules it names
 *  (the SDK carries the schema pattern seam and the value-type predicates).
 *
 *  The realm answers first, handing back the instances this kernel is already
 *  validating with — which is what makes a cached validator loadable where the
 *  kernel has no `node_modules` beside it to resolve through, a single-file
 *  executable above all. `createRequire` stays as the fallback for anything the
 *  realm does not carry, anchored at this file so it resolves through the kernel
 *  package rather than from wherever the cache file happens to live. */
const kernelRequire = createRequire(import.meta.url);
const cacheRequire = (specifier: string): unknown =>
  realmRequire(specifier) ?? kernelRequire(specifier);

/** Resolved AJV + ajv-formats versions, baked into every cache key so a
 *  pnpm/npm install that upgrades either package invalidates all stale
 *  `<hash>.cjs` files automatically. Standalone-compiled validators
 *  embed `require("ajv/dist/runtime/...")` — running a validator built
 *  against an older AJV against the current runtime is undefined
 *  behaviour, so the version pin must be part of the hash, not a manual
 *  bump.
 *
 *  Undeterminable is NOT a version: keyed on a placeholder, a validator built
 *  by one ajv is handed to another. So the disk cache is disabled instead
 *  (`validatorCacheKeyable`), which costs a compile per schema per run and
 *  cannot serve the wrong code. */
const AJV_VERSION = readCacheKeyVersion("ajv");
const AJV_FORMATS_VERSION = readCacheKeyVersion("ajv-formats");
/** RE2 compiles every schema pattern (`schemaPattern`, through `@telorun/cel`), so a
 *  validator cached against another RE2 may accept another language. */
const RE2JS_VERSION = readCacheKeyVersion("re2js");

/** The `x-telo-type` keyword emits code and messages from the value-type
 *  vocabulary, its codecs and its scalar ranges, so a cached validator built
 *  against another vocabulary would assert the wrong thing — or nothing. */
const VALUE_TYPE_DIGEST = createHash("sha256")
  .update(
    JSON.stringify({
      keyword: VALUE_TYPE_KEYWORD_VERSION,
      entries: [...VALUE_TYPES.values()],
      encodings: Object.entries(PLAIN_ENCODINGS).map(([name, codec]) => [name, codec.form]),
      scalars: Object.entries(CEL_SCALAR_FORMS).map(([name, row]) => [name, row.form, row.range?.describe]),
    }),
  )
  .digest("hex")
  .slice(0, 16);
/** The Telo format vocabulary decides which `format:` values a compiled
 *  validator checks at all — a name unknown when it was compiled is skipped —
 *  so a validator cached against another vocabulary may check nothing. */
export function formatVocabularyDigest(entries: readonly TeloFormatEntry[]): string {
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 16);
}
/** What the cache key is taken over. Bump it with any change to that. */
const CACHE_KEY_VERSION = 2;
export const VALIDATOR_RUNTIME_TAG =
  `ajv@${AJV_VERSION}+ajv-formats@${AJV_FORMATS_VERSION}+re2js@${RE2JS_VERSION}+value-types@${VALUE_TYPE_DIGEST}` +
  `+formats@${formatVocabularyDigest([...TELO_FORMATS.values()])}` +
  `+cache-key@${CACHE_KEY_VERSION}+references@${SCHEMA_REFERENCE_COMPILE_VERSION}+array-keywords@${ARRAY_APPLICATOR_KEYWORDS_VERSION}`;

/** Whether a compiled validator may be persisted or read back at all. */
function validatorCacheKeyable(report: (message: string) => void): boolean {
  if (AJV_VERSION && AJV_FORMATS_VERSION && RE2JS_VERSION) return true;
  reportUndeterminableVersion("validator", ["ajv", "ajv-formats", "re2js"], report);
  return false;
}

const SHA256_HEADER_PATTERN = /^\/\/ sha256:([0-9a-f]{64})\n/;

/** Verify a cached validator file's SHA-256 integrity header and return
 *  the body when the digest matches. Returns `null` on any mismatch /
 *  malformed header — the caller treats that as a cache miss and
 *  recompiles + overwrites the file. */
function verifyAndExtractBody(text: string): string | null {
  const match = text.match(SHA256_HEADER_PATTERN);
  if (!match) return null;
  const body = text.slice(match[0].length);
  const actual = createHash("sha256").update(body).digest("hex");
  return actual === match[1] ? body : null;
}

/** Schema keywords whose VALUE is a map keyed by author-chosen names rather
 *  than by keyword. A name may legitimately be `x-telo-…`, so the strip below
 *  must not treat a key in one of these maps as an annotation. */
const NAME_KEYED_SCHEMA_KEYWORDS = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "dependentRequired",
  "$defs",
  "definitions",
]);

/** Schema keywords whose value is DATA, not a subschema. The strip must not
 *  descend into them at all: an `x-telo-…` key inside a `const` / `default` /
 *  `enum` member is part of the value being matched or filled, so removing it
 *  would change what the validator accepts and what it writes — and would make
 *  two schemas that differ only there hash alike. */
const DATA_VALUE_KEYWORDS = new Set(["const", "default", "enum", "examples"]);

/** Annotations that DO emit validation code, and so must survive the strip and stay
 *  in the cache key. `x-telo-type` is the only one: bytes have no JSON Schema type,
 *  so the keyword is the only thing standing between a byte slot and "accepts any
 *  object". Stripping it would silently reduce the slot to an empty schema — the
 *  precise regression the annotation was introduced to close — and, because the key
 *  is meant to describe the compiled validator, a keyword that changes the validator
 *  belongs in it.
 *
 *  Its names need no canonicalization to be safe in a key, unlike `x-telo-ref`'s:
 *  the vocabulary is closed and `Telo.`-qualified, so an author writes the
 *  canonical name or none, and a named SHAPE reaches the annotation as a `$ref`
 *  the loader already resolved. There is nothing here that the analyzer's baked
 *  view and the runtime could spell differently. */
const VALIDATING_ANNOTATIONS = new Set([X_TELO_TYPE]);

/** Deep-clone `schema` without its `x-telo-*` annotations — applied, like
 *  `schemaWithTagsAsText` (`@telorun/analyzer`), before both AJV compilation and cache
 *  hashing.
 *
 *  Almost every `x-telo-*` keyword is analyzer/editor metadata: AJV runs `strict:
 *  false` and registers the known ones as no-op keywords, so they emit no
 *  validation code. {@link VALIDATING_ANNOTATIONS} is the exception and is kept —
 *  see the note there. Leaving the rest in the hashed form makes the
 *  cache key sensitive to differences that cannot change what the validator
 *  does — and one such difference is real and systematic. The analysis
 *  registry holds a copy of each definition with `x-telo-ref.kind` canonical
 *  (`<module>.<Kind>`, in the declaring scope), and `telo install`'s warm pass
 *  bakes THAT view; the kernel's controller registry holds the definition as
 *  written, so at runtime the same kind's schema still reads `Self.Connection`. Two keys, one validator:
 *  every kind whose schema declares an alias-qualified ref missed the baked
 *  cache on every boot and tried to rewrite it — the EACCES noise on a
 *  read-only image.
 *
 *  Stripping is what makes the key describe the compiled validator and nothing
 *  else, so the two views converge without either side having to agree on an
 *  annotation's spelling. */
function stripTeloAnnotations(value: unknown, nameKeyed = false): unknown {
  // An array's items are schema nodes (`allOf`, tuple `items`), never names.
  if (Array.isArray(value)) return value.map((item) => stripTeloAnnotations(item));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!nameKeyed && k.startsWith("x-telo-") && !VALIDATING_ANNOTATIONS.has(k)) continue;
    // A data-bearing keyword's value is carried over verbatim; a name-keyed
    // map's VALUES are schema nodes again, so only its keys are exempt.
    out[k] =
      !nameKeyed && DATA_VALUE_KEYWORDS.has(k)
        ? v
        : stripTeloAnnotations(v, !nameKeyed && NAME_KEYED_SCHEMA_KEYWORDS.has(k));
  }
  return out;
}

const documentDigests = new WeakMap<object, string>();

/** The digest of a registered document's text, taken once however many keys name it. */
function documentDigest(document: object): string {
  let digest = documentDigests.get(document);
  if (digest === undefined) {
    digest = createHash("sha256").update(JSON.stringify(document)).digest("hex");
    documentDigests.set(document, digest);
  }
  return digest;
}

/** The names of the documents `document` itself references, each once. */
function referencedNames(document: object): Set<string> {
  const names = new Set<string>();
  const pending = [document];
  while (pending.length > 0) {
    for (const [key, value] of Object.entries(pending.pop()!)) {
      if (value && typeof value === "object") pending.push(value);
      else if (key !== "$ref" || typeof value !== "string") continue;
      else if (!value.startsWith("#")) names.add(value.split("#")[0]!);
    }
  }
  names.delete("");
  return names;
}

/** Every document `schema` reaches by `$ref`, by the name it is reached under;
 *  `documentOf` answers one, asked once per name. A question costs what its schema
 *  reaches, so compiling each of n chained shapes walks n reaches. */
function reachedDocuments(schema: object, documentOf: (name: string) => object | undefined): Map<string, object> {
  const reached = new Map<string, object>();
  const asked = new Set<string>();
  const pending = [schema];
  while (pending.length > 0) {
    for (const name of referencedNames(pending.pop()!)) {
      if (asked.has(name)) continue;
      asked.add(name);
      const document = documentOf(name);
      if (!document) continue;
      reached.set(name, document);
      pending.push(document);
    }
  }
  return reached;
}

/** A compiled validator whose depth count may take the positions of values
 *  validated on their own. */
interface CountedValidator extends DataValidator {
  validate(data: unknown, ownValues?: OwnValuePositions): void;
  isValid(data: unknown, ownValues?: OwnValuePositions): boolean;
}

export class SchemaValidator {
  private instance: SchemaAjv | undefined;
  private typeRules = new Map<string, TypeRule[]>();
  private rawSchemas = new Map<string, object>();
  private compiledValidators = new WeakMap<object, CountedValidator>();
  private cacheDir: string | undefined;
  /** When false, the disk cache is read-only: compiled validators are still
   *  loaded from `cacheDir` but never written back. `telo run --no-cache-write`
   *  sets this so an ephemeral, read-only session rootfs validates in-memory
   *  without touching (or failing to write) the baked cache. */
  private cacheWritable = true;
  /** Tracks (schema-hash → in-memory compiled validator) so two distinct
   *  but content-equal schema objects share one compile across the kernel
   *  process — `compiledValidators` is keyed by object identity and would
   *  miss those cases. */
  private hashCache = new Map<string, CountedValidator>();
  /** Hashes whose compile went through the disk layer. A `persist: false`
   *  compile populates `hashCache` too — a repeat within the process should
   *  still collapse — but must not be mistaken for a baked entry: returning it
   *  to a persisting caller would suppress that caller's write permanently, so
   *  content shared with a warmable schema would never reach the cache. Such a
   *  caller falls through and compiles again, this time with the disk layer. */
  private persistedHashes = new Set<string>();
  /** Where cache-failure diagnostics go. Injected rather than reached for
   *  globally: this class is constructed outside the kernel's stdio scope, and
   *  §13.1 forbids the kernel writing to `process.stderr` directly. Defaults to
   *  a no-op so a standalone construction (tests, tooling) stays silent. */
  private log: Logger = NOOP_LOGGER;

  /** Route cache diagnostics through the kernel's logger. */
  setLogger(log: Logger): void {
    this.log = log;
  }

  /** Where they go, for whoever compiles through this validator for its cache alone. */
  get logger(): Logger {
    return this.log;
  }

  /** The `standalone` mirror the cache is written from: it adopts each schema a
   *  compile references from the primary, as the failure path's mirrors do.
   *  Held from the first write until {@link settle}; a derived validator, and any
   *  write after the settle, gets one that lasts for that write alone. */
  private writer: SchemaAjv | undefined;
  private settled = false;

  /** Keep one cache writer again, until {@link settle}. */
  hold(): void {
    this.origin?.hold();
    this.settled = false;
  }

  /** Let go of the cache writer, and of its generated source, now the load that
   *  filled the cache is settled; a later write makes its own. */
  settle(): void {
    if (this.origin) this.origin.settle();
    this.settled = true;
    this.writer = undefined;
  }

  private writerAjv(): SchemaAjv {
    if (this.writer) return this.writer;
    const writer = createValidatorAjv("standalone");
    if (!this.base && !this.settled) this.writer = writer;
    return writer;
  }

  /** The primary instance, holding every shape registered so far. */
  private get ajv(): SchemaAjv {
    if (!this.instance) {
      this.instance = createValidatorAjv("primary");
      for (const [name, schema] of this.rawSchemas) registerOnce(this.instance, name, schema);
    }
    return this.instance;
  }

  /** The validator a {@link fork} reads everything from but its rules, until it
   *  registers a shape that one does not hold. */
  private origin: SchemaValidator | undefined;
  /** The shapes a fork took over and registered none of itself: the first
   *  registration under such an id takes its place. */
  private inherited = new Set<string>();

  /**
   * A validator for another load, holding what this one does. What it registers
   * is its own, and a shape registered anew under an id replaces the one taken
   * over: whatever holds this validator goes on judging by the shapes it has.
   * Until a shape differs both compile as one, so an edit to none costs nothing.
   */
  fork(): SchemaValidator {
    const forked = this.configured(new SchemaValidator());
    forked.origin = this.origin ?? this;
    forked.typeRules = new Map(this.typeRules);
    return forked;
  }

  private configured(other: SchemaValidator): SchemaValidator {
    other.cacheDir = this.cacheDir;
    other.cacheWritable = this.cacheWritable;
    other.log = this.log;
    other.reportedUnusableCache = this.reportedUnusableCache;
    return other;
  }

  /** Hold the shapes of the origin itself from here on. */
  private detach(origin: SchemaValidator): void {
    this.origin = undefined;
    this.rawSchemas = new Map(origin.rawSchemas);
    this.inherited = new Set(origin.rawSchemas.keys());
  }

  /** Set on a validator {@link withShapes} derived: the validator every other
   *  schema is read from, and the shapes answered ahead of it. */
  private base:
    | { parent: SchemaValidator; shapes: (id: string) => object | undefined; adopted: WeakMap<object, object> }
    | undefined;
  private readonly reachesOwnMemo = new WeakMap<object, boolean>();

  /**
   * A validator answering each named shape `shapes` holds ahead of this one's
   * copy under the same id, and every other schema from this one: a module
   * instance's running configuration, where one canonical id may hold a content
   * of its own — a library imported twice under different inputs holds one
   * shape two ways in one process. A schema reaching none of `shapes` is
   * compiled by this validator, so only what differs is compiled again.
   */
  withShapes(shapes: (id: string) => object | undefined): SchemaValidator {
    const derived = this.configured(new SchemaValidator());
    derived.base = { parent: this, shapes, adopted: new WeakMap() };
    return derived;
  }

  /** The schema registered under `name`: a derived validator's own shape
   *  first — its hoisted fragments carried, as a registered shape carries
   *  them — then its parent's. */
  private rawSchema(name: string): object | undefined {
    if (this.origin) return this.origin.rawSchema(name);
    const base = this.base;
    if (!base) return this.rawSchemas.get(name);
    const own = base.shapes(name);
    if (!own) return base.parent.rawSchema(name);
    if (!base.adopted.has(own)) this.adoptShapes(own, own);
    return base.adopted.get(own);
  }

  /**
   * Adopts every shape of this derived validator's own that `schema` reaches, `own`
   * among them: each carries the hoisted fragments of all it reaches, as
   * `withReachedFragmentDefs` answers it. They are read from the documents holding
   * them back to what refers there, so shapes leading to one another are answered
   * together and each document is read once.
   */
  private adoptShapes(schema: object, own?: object): void {
    const { parent, shapes, adopted } = this.base!;
    const adopting = new Set(own ? [own] : []);
    /** The documents reached, each with those referring to it. */
    const referrers = new Map<object, object[]>([[schema, []]]);
    const complete = new Set<object>();
    const named = new Map<string, object | undefined>();
    const documentOf = (name: string): object | undefined => {
      const shape = shapes(name);
      if (!shape) return parent.rawSchema(name);
      const known = adopted.get(shape);
      (known ? complete : adopting).add(known ?? shape);
      return known ?? shape;
    };
    for (const document of referrers.keys()) {
      if (complete.has(document)) continue;
      for (const name of referencedNames(document)) {
        if (!named.has(name)) named.set(name, documentOf(name));
        const target = named.get(name);
        if (!target) continue;
        const known = referrers.get(target);
        if (known) known.push(document);
        else referrers.set(target, [document]);
      }
    }
    const carried = new Map<object, Map<string, unknown>>();
    for (const document of referrers.keys()) {
      for (const [key, body] of Object.entries((document as { $defs?: object }).$defs ?? {})) {
        if (!isHoistedFragmentDefKey(key)) continue;
        const pending = [document];
        while (pending.length > 0) {
          const at = pending.pop()!;
          let holds = carried.get(at);
          if (!holds) carried.set(at, (holds = new Map()));
          if (holds.has(key)) continue;
          holds.set(key, body);
          for (const referrer of referrers.get(at)!) pending.push(referrer);
        }
      }
    }
    for (const shape of adopting) {
      const $defs = (shape as { $defs?: object }).$defs ?? {};
      const added = [...(carried.get(shape) ?? [])].filter(([key]) => !Object.hasOwn($defs, key));
      adopted.set(shape, added.length === 0 ? shape : { ...shape, $defs: { ...$defs, ...Object.fromEntries(added) } });
    }
  }

  /** Whether `schema` reaches, by `$ref`, a shape this derived validator
   *  answers itself. */
  private reachesOwn(schema: object): boolean {
    const base = this.base;
    if (!base) return false;
    const known = this.reachesOwnMemo.get(schema);
    if (known !== undefined) return known;
    let reaches = false;
    reachedDocuments(schema, (name) => {
      reaches ||= base.shapes(name) !== undefined;
      // Once one is met, nothing further is read.
      return reaches ? undefined : base.parent.rawSchema(name);
    });
    this.reachesOwnMemo.set(schema, reaches);
    return reaches;
  }

  addSchema(name: string, schema: object): void {
    if (this.base) return this.base.parent.addSchema(name, schema);
    if (this.origin) {
      if (isDeepStrictEqual(this.origin.rawSchemas.get(name), schema)) return;
      this.detach(this.origin);
    }
    if (this.inherited.delete(name)) {
      if (!isDeepStrictEqual(this.rawSchemas.get(name), schema)) this.replace(name, schema);
      return;
    }
    registerOnce(this.ajv, name, schema);
    if (this.failurePath) {
      registerOnce(this.failurePath.filling, name, schema);
      registerOnce(this.failurePath.locating, name, schema);
    }
    this.rawSchemas.set(name, schema);
  }

  /** What is compiled from here on reads `schema` under `name`; a validator
   *  handed out already goes on judging by what it was compiled with. */
  private replace(name: string, schema: object): void {
    this.rawSchemas.set(name, schema);
    this.instance = undefined;
    this.writer = undefined;
    this.failurePath = undefined;
    this.compiledValidators = new WeakMap();
  }

  /** The instances {@link findingsFor} validates on: created on the first
   *  failure that needs them, holding every shape registered so far. */
  private failurePath:
    | {
        filling: SchemaAjv;
        locating: SchemaAjv;
        nodes: SchemaNodeValidator;
      }
    | undefined;

  /**
   * Validation of `schema`, or of any node of it, that reports every error —
   * where {@link compile}'s validator stops at the first — each naming the
   * schema node that raised it.
   *
   * For the failure path alone: a first error may be about a stand-in, which
   * hides whatever follows it, so a caller excusing stand-in findings needs the
   * whole set, and decides a union by asking each branch on its own.
   *
   * Asked about `schema` itself, it first fills every default {@link compile}'s
   * validator fills, INTO `value` — that one stopped at its first error, and a
   * `required` member a later default supplies must not read as missing — and
   * so must be asked about it before any node. Asked about a node, it applies
   * no default and writes nothing: a validator ignores a `default:` inside a
   * union when it runs the whole schema and applies it to a branch compiled
   * alone, which would hand the next branch a key the author never wrote.
   *
   * Compiled once per node and kept in memory; never persisted, since nothing
   * warms it and a run that validates cleanly never compiles it.
   */
  findingsFor(schema: object): SchemaNodeFindings {
    if (this.origin) return this.origin.findingsFor(schema);
    return this.failureNodes().findingsFor(schema);
  }

  private failureNodes(): SchemaNodeValidator {
    if (!this.failurePath) {
      const filling = createValidatorAjv("filling");
      const locating = createValidatorAjv("locating");
      for (const [name, raw] of this.rawSchemas) {
        registerOnce(filling, name, raw);
        registerOnce(locating, name, raw);
      }
      const fills = new WeakMap<object, ValidateFunction>();
      const nodes = new SchemaNodeValidator(locating, {
        // The primary instance may hold what the mirror does not: an id a
        // compiled schema carried.
        resolveReference: (id) => this.primaryDocument(id),
        canonical: (whole) => this.canonicalSchema(whole),
        run: (validate, value) => {
          const { view, context } = bigIntView(value);
          return validate(view, context);
        },
        fillDefaults: (whole, value) => {
          let fill = fills.get(whole);
          if (!fill) fills.set(whole, (fill = this.compileOnMirror(filling, this.canonicalSchema(whole))));
          // The fills land in the view; merged back so the judge reads them, as
          // a passing validation hands them to its caller.
          const { view, context } = bigIntView(value);
          fill(view, context);
          if (view !== value) mergeFilledDefaults(value, view);
        },
      });
      this.failurePath = { filling, locating, nodes };
    }
    return this.failurePath.nodes;
  }

  /** What a `$ref` written in `node` names, read on the failure path's validator
   *  — the one that decides a refusal's unions. */
  reference(node: object, ref: string): object | undefined {
    if (this.origin) return this.origin.reference(node, ref);
    return this.failureNodes().reference(node, ref);
  }

  getSchema(name: string): object | undefined {
    return this.rawSchema(name);
  }

  /** `schema` compiled once on a mirror of the primary instance, every document it
   *  reaches adopted from it first. A reference the primary does not hold either is
   *  AJV's to refuse. */
  private compileOnMirror(mirror: SchemaAjv, schema: object): ValidateFunction {
    this.adoptOnMirror(mirror, schema);
    return mirror.compile(schema) as ValidateFunction;
  }

  /** Holds on `mirror` every document `schema` reaches, a reference read from the base
   *  AJV reads it from. One the mirror holds is still walked: what it reaches may have
   *  been registered since. */
  private adoptOnMirror(mirror: SchemaAjv, schema: object): void {
    const { opts, schemas, refs } = mirror as unknown as {
      opts: { uriResolver: Parameters<typeof resolveUrl>[0] };
      schemas: Record<string, unknown>;
      refs: Record<string, unknown>;
    };
    const resolved = (baseId: string, ref: string): string | undefined => {
      try {
        return resolveUrl(opts.uriResolver, baseId, ref);
      } catch {
        // No url is read from it: AJV raises why, should it meet it.
        return undefined;
      }
    };
    const asked = new Set<string>([""]);
    const walked = new Set<object>([schema]);
    const pending: { readonly node: object; readonly outer: string }[] = [{ node: schema, outer: "" }];
    while (pending.length > 0) {
      const { node, outer } = pending.pop()!;
      const { $id } = node as { $id?: unknown };
      const baseId = typeof $id === "string" ? normalizeId(resolved(outer, $id) ?? outer) : outer;
      for (const [key, value] of Object.entries(node)) {
        if (value && typeof value === "object") {
          pending.push({ node: value, outer: baseId });
          continue;
        }
        const url = key === "$ref" && typeof value === "string" ? resolved(baseId, value) : undefined;
        if (url === undefined) continue;
        const id = normalizeId(getFullPath(opts.uriResolver, url));
        if (asked.has(id)) continue;
        asked.add(id);
        const holder = this.primaryHolder(id);
        if (!holder || walked.has(holder.document)) continue;
        const { name, document } = holder;
        walked.add(document);
        if (!schemas[name] && !refs[name]) mirror.addSchema(document, name, undefined, false);
        pending.push({ node: document, outer: name });
      }
    }
  }

  /** The document resolving `id` and the name it is held under: its own, or for an
   *  `$id` nested in another document that document's. */
  private primaryHolder(id: string): { name: string; document: object } | undefined {
    const own = this.primaryDocument(id);
    if (own) return { name: id, document: own };
    const place = (this.ajv as unknown as { refs: Record<string, unknown> }).refs[id];
    const name = typeof place === "string" ? place.split("#")[0]! : "";
    const document = name && name !== id ? this.primaryDocument(name) : undefined;
    return document && { name, document };
  }

  /** The document the primary instance resolves `id` to, read and never
   *  compiled; for a derived validator, else the one it would register. */
  private primaryDocument(id: string): object | undefined {
    return this.registeredDocument(id) ?? (this.base ? this.rawSchema(id) : undefined);
  }

  private registeredDocument(id: string): object | undefined {
    const tables = this.ajv as unknown as {
      schemas: Record<string, unknown>;
      refs: Record<string, unknown>;
    };
    let entry = tables.schemas[id] ?? tables.refs[id];
    while (typeof entry === "string") entry = tables.schemas[entry] ?? tables.refs[entry];
    const schema = (entry as { schema?: unknown } | undefined)?.schema;
    return schema && typeof schema === "object" ? (schema as object) : undefined;
  }

  private primaryHolds(id: string): boolean {
    return this.registeredDocument(id) !== undefined;
  }

  /** `callNames` are the names the module declaring the rules resolves CEL calls
   *  through (see `type-rule-condition.ts`). */
  addTypeRules(name: string, rules: TypeRule[], callNames: ReadonlySet<string>): void {
    if (this.base) return this.base.parent.addTypeRules(name, rules, callNames);
    stampRuleCallNames(rules, callNames);
    this.typeRules.set(name, rules);
  }

  getTypeRules(name: string): TypeRule[] | undefined {
    return this.base ? this.base.parent.getTypeRules(name) : this.typeRules.get(name);
  }

  /** Enable the on-disk validator cache rooted at `dir`. Compiled AJV
   *  validators are written as standalone CJS modules keyed by content
   *  hash, so subsequent process invocations skip the ≈2–10 ms AJV
   *  codegen for each unseen schema. Safe to call before or after
   *  `compile()` — already-compiled in-memory entries are unaffected.
   *  The caller is responsible for choosing a writable directory; the
   *  kernel anchors this under `<entry-dir>/.telo/cache/manifests/__validators/`
   *  so it lives next to the manifest cache and rides along in
   *  `COPY --from=build /srv /srv` Docker images. */
  setCacheDir(dir: string | undefined, opts?: { write?: boolean }): void {
    this.cacheDir = dir;
    this.cacheWritable = opts?.write ?? true;
  }

  /** Compile `schema` to a validator, reusing the in-memory and on-disk caches.
   *
   *  `persist: false` keeps the compile in memory only — no disk read, no disk
   *  write. It is for a schema the build-time warm cannot see: an author-written
   *  JSON Schema sitting in a RESOURCE field (`ctx.createSchemaValidator`),
   *  rather than a kind's config schema or an invocation contract. Those are
   *  baked by `precompileDefinitionSchemas`; a resource-field schema never was,
   *  so persisting it only ever produced a miss-then-write on every boot — the
   *  EACCES noise on a read-only image. Declining to own what it cannot warm is
   *  the cache being honest, not a capability given up: the in-memory layers
   *  still collapse a repeat compile within the process.
   *
   *  `ownValues` names the values the validated value holds that are validated on
   *  their own, each counted as a leaf of its depth (`own-value-positions.ts`). */
  compile(schema: any, options?: { persist?: boolean; ownValues?: OwnValuePositions }): DataValidator {
    if (this.origin) return this.origin.compile(schema, options);
    if (this.base && !(schema && typeof schema === "object" && this.reachesOwn(schema))) {
      return this.base.parent.compile(schema, options);
    }
    const shared = this.compileShared(schema, options);
    const ownValues = options?.ownValues;
    if (!ownValues) return shared;
    return { validate: (data) => shared.validate(data, ownValues), isValid: (data) => shared.isValid(data, ownValues) };
  }

  private compileShared(schema: any, options?: { persist?: boolean }): CountedValidator {
    if (schema && typeof schema === "object") {
      const cached = this.compiledValidators.get(schema as object);
      if (cached) return cached;
    }

    // Asked together, so what they share is walked once for all of them.
    if (this.base) this.adoptShapes(schema);
    const sanitized = this.canonicalSchema(schema);
    const referenced = this.referencedSchemas(sanitized);
    // A derived validator registers what it reaches as it first compiles it.
    if (this.base) {
      for (const [name, target] of referenced) if (!this.primaryHolds(name)) this.ajv.addSchema(target, name);
    }

    const hash = createHash("sha256")
      .update(
        JSON.stringify({
          runtime: VALIDATOR_RUNTIME_TAG,
          schema: sanitized,
          // Keyed by the content compiled: an entry keyed by a later
          // registration's content is never read.
          references: "compiled",
          referenced: referenced.map(([name, document]) => [name, documentDigest(document)]),
        }),
      )
      .digest("hex")
      .slice(0, 32);
    const persist = options?.persist ?? true;
    const cachedByHash = this.hashCache.get(hash);
    if (cachedByHash && (!persist || this.persistedHashes.has(hash))) {
      if (schema && typeof schema === "object") {
        this.compiledValidators.set(schema as object, cachedByHash);
      }
      return cachedByHash;
    }

    const validate = this.compileAjvOrLoadCached(sanitized, hash, persist);
    if (persist) this.persistedHashes.add(hash);

    // AJV's type check is `typeof data == "number"`, so a CEL integer — a BigInt —
    // is rejected at an `integer` slot no matter what the author writes. Check a
    // normalized VIEW instead and merge the `useDefaults` fills back, so the value
    // that reaches the controller keeps its 64-bit range. The view is the same
    // reference when there was nothing to normalize, which is what keeps the
    // BigInt-free path identical to a plain `validate(data)`; its context locates
    // the root, so a range check can tell a rendered wide integer from a written one.
    // A default at a slot whose value type is held as an instance is filled first,
    // decoded as its literal would be: AJV would write the raw text the assertion refuses.
    const external = (id: string) =>
      (this.rawSchema(id) ?? (id === ManifestRootSchema.$id ? ManifestRootSchema : undefined)) as
        | Record<string, any>
        | undefined;
    // An `if` is judged on the failure path's instance, which applies no default.
    let decide: ReturnType<typeof schemaIfJudgement> | undefined;
    const fillDefaults = valueTypeDefaultFiller(sanitized as Record<string, any>, external, (part, value, keys) =>
      (decide ??= schemaIfJudgement(this.failureNodes()))(part, value, keys),
    );
    // A value nested past the shared limit is refused unvalidated, whatever this
    // engine's stack could follow (`ValueDepthExceededError`).
    const check = (data: any, ownValues?: OwnValuePositions): boolean => {
      assertValueDepth(data, ownValues);
      fillDefaults?.(data);
      const { view, context } = bigIntView(data);
      const ok = validate(view, context);
      if (ok && view !== data) mergeFilledDefaults(data, view);
      return ok;
    };

    const validator: CountedValidator = {
      validate: (data: any, ownValues?: OwnValuePositions) => {
        if (!check(data, ownValues)) {
          // The first failure is reported, its unions decided by the judge.
          const judged = judgeSchemaFindings(validate.errors, {
            value: data,
            schema,
            validate: (node, value) => this.findingsFor(schema)(node, value),
            reference: (node, ref) => this.reference(node, ref),
          });
          // Refused either way; where judging its unions could not finish, the
          // validator's own findings are phrased.
          const findings = judged.finished ? judged.issues : (validate.errors ?? []);
          // Reports `data`, not the normalized view: the view renders a wide
          // integer through a double, so the digits it prints for the offending
          // value would not be the ones the author wrote.
          throw new SchemaValidationError(
            `Invalid value passed: ${describeValue(data)}. Error: ${formatAjvErrors(findings, data)}`,
            schemaIssues(findings, data),
            findings,
          );
        }
      },
      isValid: (data: any, ownValues?: OwnValuePositions) => check(data, ownValues),
    };

    this.hashCache.set(hash, validator);
    if (schema && typeof schema === "object") {
      this.compiledValidators.set(schema as object, validator);
    }

    return validator;
  }

  /** Every registered shape `schema` reaches by `$ref`, transitively, by name:
   *  a compiled validator inlines them, so the cache key must cover their
   *  content and not only the reference's text — the content the instance
   *  compiles against, which keeps the first of two registrations under one id. */
  private referencedSchemas(schema: object): [string, object][] {
    const reached = reachedDocuments(schema, (name) => {
      const raw = this.rawSchema(name);
      return raw && (this.registeredDocument(name) ?? raw);
    });
    return [...reached].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** `schema` as it is compiled and hashed: a bare property map widened to an
   *  object schema, the implicit `kind` / `metadata` admitted beside a closed
   *  one, annotations stripped and tagged carriers read as text. */
  private canonicalSchema(schema: any): object {
    // A value type is a whole schema too: an instance has no JSON `type`, and no
    // property map can name a property `x-telo-type`.
    const isFullSchema =
      ("type" in schema && typeof schema.type === "string") ||
      "allOf" in schema ||
      "anyOf" in schema ||
      "oneOf" in schema ||
      "$ref" in schema ||
      X_TELO_TYPE in schema;
    const normalized = isFullSchema
      ? schema
      : {
          type: "object",
          properties: schema,
          required: Object.keys(schema),
          additionalProperties: false,
        };
    const withImplicit =
      normalized.additionalProperties === false
        ? {
            ...normalized,
            properties: {
              kind: { type: "string" },
              metadata: { type: "object" },
              ...normalized.properties,
            },
          }
        : normalized;

    // A pointer `$ref` based in this schema compiles a named shape it reaches
    // against this document, so the shapes' hoisted fragments are carried here.
    const injected = withReachedFragmentDefs(withImplicit, (id) => this.rawSchema(id) as Record<string, any> | undefined);

    // Canonicalize tagged carriers (an `!interpolate` in a `description`, a
    // `!cel` tag, …) to their bare source text so AJV can
    // meta-validate the schema it compiles, and so the raw (warm-pass) and
    // precompiled (runtime) views of one schema land on the same cache key. The
    // hashed and the compiled schema are this same canonical form. See
    // `schemaWithTagsAsText`.
    return schemaWithTagsAsText(stripTeloAnnotations(injected)) as object;
  }

  /** Load `<cacheDir>/<hash>.cjs` if present, else compile via AJV and
   *  persist as standalone CJS. Cached files start with a
   *  `// sha256:<hex>\n` header covering the rest of the file; a
   *  mismatch (truncated write, FS corruption, tampering inside a baked
   *  Docker image) is treated as a cache miss and the validator is
   *  recompiled — and overwritten — so the cache self-heals. The cached
   *  body is wrapped so its embedded `require("ajv/...")` /
   *  `require("ajv-formats/...")` calls resolve against the kernel
   *  package; the cache file lives outside any `node_modules` tree, so a
   *  bare `require()` from its own path would fail.
   *
   *  **A miss and a failure are different outcomes.** An absent file, or one
   *  whose integrity header does not match, is an ordinary miss: rewriting it is
   *  the designed recovery, so it stays silent. A file that is present and
   *  intact and still cannot be LOADED means the cache is unusable in this
   *  environment — every entry will fail the same way — so it is reported with
   *  the path and the reason rather than logged per entry and lost in the noise.
   *  Neither outcome aborts compilation. */
  private compileAjvOrLoadCached(
    schema: any,
    hash: string,
    persist: boolean,
  ): ValidateFunction {
    // `persist: false` drops the whole disk layer — the read too, not just the
    // write. Nothing bakes these entries, so a lookup is an ENOENT probe whose
    // only possible hit is one this process wrote on an earlier run.
    const cacheDir =
      persist && validatorCacheKeyable((message) => this.log.error(message))
        ? this.cacheDir
        : undefined;
    if (cacheDir) {
      const cachePath = path.join(cacheDir, `${hash}.cjs`);
      let text: string | undefined;
      try {
        text = fs.readFileSync(cachePath, "utf-8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
          this.reportUnusableCache(cachePath, err);
        }
      }
      const body = text === undefined ? null : verifyAndExtractBody(text);
      // Header missing or mismatched: a truncated write or a tampered file. The
      // write step below overwrites it with a fresh hash header.
      if (body !== null) {
        const loaded = this.loadStandalone(body, cachePath);
        if (loaded) return loaded;
      }
    }

    if (!(cacheDir && this.cacheWritable)) return this.ajv.compile(schema) as ValidateFunction;

    // Compiled on the writer, the text written, and the validator loaded from
    // that text, as a hit loads it: cold and warm starts run the same validators
    // and none of them keeps source.
    const { $id } = schema as { $id?: unknown };
    // A later schema may reference this one by its id, whichever writer compiles it.
    if (typeof $id === "string") registerOnce(this.ajv, $id, schema);
    const writer = this.writerAjv();
    const compiled = this.compileOnMirror(writer, schema);
    let body: string;
    try {
      body = standaloneCode(writer, compiled);
    } catch (err) {
      this.log.warn("validator cache write failed", { "telo.validator.hash": hash }, { error: err });
      return compiled;
    }
    const cachePath = path.join(cacheDir, `${hash}.cjs`);
    try {
      const integrity = createHash("sha256").update(body).digest("hex");
      fs.mkdirSync(cacheDir, { recursive: true });
      publishCacheFileSync(cachePath, `// sha256:${integrity}\n${body}`);
    } catch (err) {
      this.log.warn("validator cache write failed", { "telo.validator.hash": hash }, { error: err });
    }
    return this.loadStandalone(body, cachePath) ?? compiled;
  }

  /** The validator a standalone text defines, or undefined once the cache is
   *  reported unusable here. */
  private loadStandalone(body: string, cachePath: string): ValidateFunction | undefined {
    try {
      const factory = new Function("require", "module", "exports", `${body}\nreturn module.exports;`);
      const mod: { exports: any } = { exports: {} };
      const loaded = factory(cacheRequire, mod, mod.exports);
      if (typeof loaded === "function") return loaded as ValidateFunction;
      this.reportUnusableCache(cachePath, new Error(`cached validator exported ${typeof loaded}, not a function`));
    } catch (err) {
      this.reportUnusableCache(cachePath, err);
    }
    return undefined;
  }

  /** Say once that the validator cache cannot be read here, and why.
   *
   *  Once per process: the cause is a property of the installation — a missing
   *  ajv runtime, an unreadable directory — so one report per compiled schema
   *  would be the same sentence a hundred times, which is how a cache that never
   *  hit went unnoticed. */
  private reportedUnusableCache = false;
  private reportUnusableCache(cachePath: string, err: unknown): void {
    if (this.reportedUnusableCache) return;
    this.reportedUnusableCache = true;
    this.log.error(
      "compiled validator cache is unusable; every schema will be recompiled on every run",
      { "telo.validator.cache": cachePath },
      { error: err },
    );
  }

  composeWithRules(base: DataValidator, typeName: string, rules: TypeRule[]): DataValidator {
    return {
      validate: (data: any) => {
        base.validate(data);
        for (const rule of rules) {
          let result: unknown;
          try {
            result = ruleCondition(rule)(data);
          } catch (err) {
            throw new RuntimeError(
              "ERR_TYPE_VALIDATION_FAILED",
              `Type "${typeName}" rule evaluation failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          if (result !== true) {
            throw new RuntimeError(
              rule.code ?? "ERR_TYPE_VALIDATION_FAILED",
              rule.message ?? `Type "${typeName}" validation failed: rule "${rule.code}" not satisfied`,
            );
          }
        }
      },
      isValid: (data: any) => {
        if (!base.isValid(data)) return false;
        for (const rule of rules) {
          try {
            if (ruleCondition(rule)(data) !== true) return false;
          } catch {
            return false;
          }
        }
        return true;
      },
    };
  }
}
