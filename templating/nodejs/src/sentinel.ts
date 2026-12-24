import { parseRefSource, type ParsedRef, type RefRefusal } from "./engines/ref.js";

/** Sentinel object produced by the YAML loader for a tagged scalar (e.g. `!cel
 *  'variables.port'`). Travels through the manifest tree as the parsed value;
 *  precompile and the analyzer key off `__tagged === true` to dispatch to the
 *  right engine. The object is intentionally a plain JSON-shaped record so it
 *  survives `Document.toJSON()` and `JSON.parse(JSON.stringify(...))` without
 *  loss. */
export interface TaggedSentinel {
  readonly __tagged: true;
  readonly engine: string;
  readonly source: string;
  /** `!ref` only: what the text names, by the `!ref` engine's grammar. */
  readonly parsed?: ParsedRef;
  /** `!ref` only: the text is outside the grammar. */
  readonly refusal?: RefRefusal;
}

/** A `!ref` sentinel, carrying the engine's verdict on its text — exactly one
 *  of `parsed` / `refusal`, attached when the sentinel is made. */
export type RefSentinel = TaggedSentinel & { readonly engine: "ref" };

export function isTaggedSentinel(v: unknown): v is TaggedSentinel {
  return (
    v !== null &&
    typeof v === "object" &&
    (v as { __tagged?: unknown }).__tagged === true &&
    typeof (v as { engine?: unknown }).engine === "string" &&
    typeof (v as { source?: unknown }).source === "string"
  );
}

/** The sentinel a tagged scalar becomes. A `!ref` one carries the `!ref`
 *  engine's verdict on its text, so no reader keeps a grammar of its own. */
export function makeTaggedSentinel(engine: string, source: string): TaggedSentinel {
  if (engine === REF_ENGINE) return { __tagged: true, engine, source, ...parseRefSource(source) };
  return { __tagged: true, engine, source };
}

/** The `!ref` engine's name. */
export const REF_ENGINE = "ref";

/** True when `v` is a `!ref <name>` sentinel — i.e. a resource reference
 *  marked at parse time. Downstream walkers (analyzer ref validation,
 *  inline normalization, dependency graph, kernel resource resolution)
 *  use this to tell a reference from an inline definition without
 *  inferring intent from field presence. */
export function isRefSentinel(v: unknown): v is RefSentinel {
  return isTaggedSentinel(v) && v.engine === REF_ENGINE;
}

/** The CEL engine's name. Beside the other sentinel predicates for the same
 *  reason they are: a consumer that spells an engine name inline is a second
 *  place the registry's key is written down. */
export const CEL_ENGINE = "cel";

/** Engine names of the two file-embedding tags. Named here beside the other
 *  sentinel predicates so the kernel's resolution pass and the engines
 *  themselves agree on one spelling. */
export const INCLUDE_TEXT_ENGINE = "include-text";
export const INCLUDE_BYTES_ENGINE = "include-bytes";

/** Engine name of the tag naming a file or directory that ships with the
 *  module, by its location rather than its contents. */
export const MODULE_PATH_ENGINE = "module-path";

/** Engine name of the tag naming what a `native:` entry ships for the running
 *  platform. */
export const NATIVE_PATH_ENGINE = "native-path";

/**
 * The dotted chain a value names, or undefined.
 *
 * Only a PLAIN CHAIN written as a `!cel` value — `steps.encode.result.output`.
 * An expression that COMPUTES rather than names has no schema to read off a
 * context, so a caller that navigates one gets nothing and reports nothing:
 * silence where the analyzer knows least is the conservative direction.
 *
 * Here rather than in each caller because "is this expression a plain chain" is
 * one question, and two copies of the answer would eventually disagree about a
 * shape like `a.b[0]`.
 */
export function plainChainOf(value: unknown): string | undefined {
  if (!isTaggedSentinel(value) || value.engine !== CEL_ENGINE) return undefined;
  const trimmed = value.source.trim();
  return /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(trimmed)
    ? trimmed
    : undefined;
}

/** Engine name of the tag for a field that names a place: a plain member chain, delivered
 *  as `{ root, path }`. */
export const PATH_ENGINE = "path";

/** True when `v` is a `!path` sentinel. */
export function isPathSentinel(v: unknown): v is TaggedSentinel & { engine: typeof PATH_ENGINE } {
  return isTaggedSentinel(v) && v.engine === PATH_ENGINE;
}

/** Both file-embedding tag names, for a consumer holding an engine NAME rather
 *  than a value (the analyzer's expression walk reports names). */
export const INCLUDE_ENGINE_NAMES: ReadonlySet<string> = new Set([
  INCLUDE_TEXT_ENGINE,
  INCLUDE_BYTES_ENGINE,
]);

/** True when `v` is an `!include-text` / `!include-bytes` sentinel — a file
 *  embed marked at parse time and still unresolved.
 *
 *  The kernel's creation-time resolution keys off this the way Phase-5
 *  injection keys off {@link isRefSentinel}. Both tags survive precompile as
 *  markers rather than collapsing to a value, because the read is deferred: a
 *  manifest load must not pull payload layers, and the analyzer that types the
 *  slot cannot open files at all. */
export function isIncludeSentinel(
  v: unknown,
): v is TaggedSentinel & { engine: typeof INCLUDE_TEXT_ENGINE | typeof INCLUDE_BYTES_ENGINE } {
  return (
    isTaggedSentinel(v) && (v.engine === INCLUDE_TEXT_ENGINE || v.engine === INCLUDE_BYTES_ENGINE)
  );
}

/** True when `v` is an unresolved `!module-path` sentinel. Resolved at resource
 *  creation beside the embeds, for the same reason: naming a module file must
 *  not pull the payload at manifest load. */
export function isModulePathSentinel(
  v: unknown,
): v is TaggedSentinel & { engine: typeof MODULE_PATH_ENGINE } {
  return isTaggedSentinel(v) && v.engine === MODULE_PATH_ENGINE;
}

/** True when `v` is an unresolved `!native-path` sentinel, resolved at resource
 *  creation beside `!module-path`. */
export function isNativePathSentinel(
  v: unknown,
): v is TaggedSentinel & { engine: typeof NATIVE_PATH_ENGINE } {
  return isTaggedSentinel(v) && v.engine === NATIVE_PATH_ENGINE;
}

/** Every tag that names a module file by its path in the module, for a check that
 *  holds for all of them (a tag on a document nothing instantiates is read by
 *  nothing). `!native-path` names a `native:` entry instead, and is judged whole
 *  against that block. */
export const MODULE_FILE_ENGINE_NAMES: ReadonlySet<string> = new Set([
  INCLUDE_TEXT_ENGINE,
  INCLUDE_BYTES_ENGINE,
  MODULE_PATH_ENGINE,
]);
