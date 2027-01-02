/**
 * The built-in text vocabulary's single reader — the `ref-slot.ts` / `step-slot.ts`
 * precedent.
 *
 * Three fragments mark where text shown to a person is written:
 *
 * - `telo://manifest#/$defs/Message` — a pattern, or a plural selection;
 * - `telo://manifest#/$defs/Text` — a Message, or `{ text: Message, context }`;
 * - `telo://manifest#/$defs/TextCatalog` — `{ lang, texts: [{ text, context?, translation }] }`.
 *
 * Each is recognised by the `x-telo-fragment` stamp fragment expansion leaves on the
 * slot, never by a field name. Two annotations ride beside them:
 *
 * - `x-telo-text-context: "<context>"` on a DATA schema node — the context of that
 *   node's `title`, `description` and enum labels;
 * - `x-telo-text-values-for: "<JSON Pointer>"` on the node holding a message's
 *   values — the `Text` they bind, relative to the enclosing value (the object
 *   holding the annotated field; for a callable parameter, the argument record
 *   keyed by parameter name).
 *
 * - `x-telo-text-values: { <name>: <schema> }` on a `Text` / `Message` node — the
 *   values its reader formats it with (`{}` for none), so a placeholder no reader
 *   binds is refused where the text is written.
 *
 * - `x-telo-text-values-from: "<relative JSON pointer>"` on a `Text` / `Message`
 *   node — the values are the REQUIRED string or number properties of the JSON
 *   Schema the pointer names in the value (`0/data`, the sibling `data` of the
 *   object holding the text): a throws code's display message is formatted with the
 *   error's data, and only a property every error carries can fill it.
 *
 * A fourth fragment, `telo://manifest#/$defs/TextRecord`, types a text as a
 * controller already received it; it is opaque here — the walk never enters one.
 *
 * Both halves read this file: `telo check` walks literals, the kernel walks the
 * values a resource is created with. Browser-safe: no Node built-ins.
 */
import { manifestFragmentOf } from "./manifest-schemas.js";
import {
  referenceTarget,
  renderValuePath,
  safeRegExp,
  schemaReachGate,
  walkValueSchema,
  type Holder,
  type NamedShapeResolver,
  type SchemaVisit,
  type ValuePath,
} from "./value-schema-walk.js";
import { writtenBranches } from "./written-branches.js";

export { referenceTarget, renderValuePath, safeRegExp, type ValuePath };

export const MESSAGE_FRAGMENT = "Message";
export const TEXT_FRAGMENT = "Text";
export const TEXT_CATALOG_FRAGMENT = "TextCatalog";
export const TEXT_CONTEXT_ANNOTATION = "x-telo-text-context";
export const TEXT_VALUES_FOR_ANNOTATION = "x-telo-text-values-for";
export const TEXT_VALUES_ANNOTATION = "x-telo-text-values";
export const TEXT_VALUES_FROM_ANNOTATION = "x-telo-text-values-from";
export const TEXT_RECORD_FRAGMENT = "TextRecord";

/** The language a module writes in when it declares no `lang:`. */
export const UNDETERMINED_LANGUAGE = "und";

/** One source of `x-telo-text-values-from`: a relative pointer or a scope path. */
const TEXT_VALUES_SOURCE_PATTERN = "^((0|[1-9][0-9]*)(/.*)?|[A-Za-z_][A-Za-z0-9_]*(/[^/]+)*)$";

/** What each annotation's value must be, as JSON Schema — the data-schema
 *  annotation vocabulary's entries, validated where each annotation is read. */
export const TEXT_ANNOTATION_VALUE_SCHEMAS: Readonly<Record<string, Record<string, unknown>>> = {
  [TEXT_CONTEXT_ANNOTATION]: { type: "string", minLength: 1 },
  [TEXT_VALUES_FOR_ANNOTATION]: { type: "string", pattern: "^/" },
  [TEXT_VALUES_FROM_ANNOTATION]: {
    anyOf: [
      { type: "string", pattern: TEXT_VALUES_SOURCE_PATTERN },
      { type: "array", minItems: 1, items: { type: "string", pattern: TEXT_VALUES_SOURCE_PATTERN } },
    ],
  },
};

export type TextFragment = typeof MESSAGE_FRAGMENT | typeof TEXT_FRAGMENT | typeof TEXT_CATALOG_FRAGMENT;

/** The text fragment a schema node is stamped with, or undefined. */
export function textFragmentOf(schema: unknown): TextFragment | undefined {
  const name = manifestFragmentOf(schema);
  return name === MESSAGE_FRAGMENT || name === TEXT_FRAGMENT || name === TEXT_CATALOG_FRAGMENT
    ? name
    : undefined;
}

/** True when `schema` is a `TextRecord` slot: opaque to every text walk. */
export function isTextRecordSchema(schema: unknown): boolean {
  return manifestFragmentOf(schema) === TEXT_RECORD_FRAGMENT;
}

/** True when `schema` is a slot typed by the `Text` fragment. */
export function isTextSchema(schema: unknown): boolean {
  return textFragmentOf(schema) === TEXT_FRAGMENT;
}

/**
 * True when `schema` is a union offering both a `Text` and a `TextRecord`
 * branch: a slot that takes a text as written OR the record of one already
 * shown. An expression there is admitted by the record branch alone — its value
 * must be a record, never a text it computes (`TEXT_ARGUMENT_COMPUTED` /
 * `ERR_TEXT_ARGUMENT_COMPUTED`), since a computed text can be neither checked
 * nor translated.
 */
export function isTextOrRecordUnion(
  schema: unknown,
  root: Record<string, any>,
  resolveRef?: TextWalkOptions["resolveRef"],
): boolean {
  if (!isPlainObject(schema)) return false;
  const branches = [...(Array.isArray(schema.anyOf) ? schema.anyOf : []), ...(Array.isArray(schema.oneOf) ? schema.oneOf : [])];
  let text = false;
  let record = false;
  for (const branch of branches) {
    let node: unknown = branch;
    if (isPlainObject(node) && typeof node.$ref === "string" && textFragmentOf(node) === undefined && !isTextRecordSchema(node)) {
      node = referenceTarget(node.$ref, root, resolveRef)?.schema;
    }
    if (textFragmentOf(node) === TEXT_FRAGMENT) text = true;
    if (isTextRecordSchema(node)) record = true;
  }
  return text && record;
}

/**
 * The text fragment a library `variables:` / `secrets:` entry takes when the
 * entry is a TEXT PARAMETER: typed `Text` or `Message`, or a union of either with
 * `TextRecord`. Whoever imports the library writes the text, and the library
 * reads it as a `TextRecord`; undefined for any other entry.
 */
export function textParameterFragment(
  entry: unknown,
  root: Record<string, any> = isPlainObject(entry) ? entry : {},
  resolveRef?: TextWalkOptions["resolveRef"],
): typeof TEXT_FRAGMENT | typeof MESSAGE_FRAGMENT | undefined {
  const own = textFragmentOf(entry);
  if (own === TEXT_FRAGMENT || own === MESSAGE_FRAGMENT) return own;
  if (!isPlainObject(entry)) return undefined;
  const branches = [...(Array.isArray(entry.anyOf) ? entry.anyOf : []), ...(Array.isArray(entry.oneOf) ? entry.oneOf : [])];
  let text: typeof TEXT_FRAGMENT | typeof MESSAGE_FRAGMENT | undefined;
  let record = false;
  for (const branch of branches) {
    let node: unknown = branch;
    if (isPlainObject(node) && typeof node.$ref === "string" && textFragmentOf(node) === undefined && !isTextRecordSchema(node)) {
      node = referenceTarget(node.$ref, root, resolveRef)?.schema;
    }
    const fragment = textFragmentOf(node);
    if (fragment === TEXT_FRAGMENT || fragment === MESSAGE_FRAGMENT) text = text === TEXT_FRAGMENT ? text : fragment;
    else if (isTextRecordSchema(node)) record = true;
    else return undefined;
  }
  return text && record ? text : undefined;
}

/** True when a schema a value is produced from can only hold a text record or
 *  null: the `TextRecord` fragment, or a union of it with `null`. */
export function producesTextRecord(
  schema: unknown,
  root: Record<string, any> = isPlainObject(schema) ? schema : {},
  resolveRef?: TextWalkOptions["resolveRef"],
): boolean {
  const resolved = (node: unknown): unknown =>
    isPlainObject(node) && typeof node.$ref === "string" && !isTextRecordSchema(node)
      ? referenceTarget(node.$ref, root, resolveRef)?.schema
      : node;
  const node = resolved(schema);
  if (isTextRecordSchema(node)) return true;
  if (!isPlainObject(node)) return false;
  const branches = [...(Array.isArray(node.anyOf) ? node.anyOf : []), ...(Array.isArray(node.oneOf) ? node.oneOf : [])];
  if (branches.length === 0) return false;
  let record = false;
  for (const branch of branches) {
    const at = resolved(branch);
    if (isTextRecordSchema(at)) record = true;
    else if (!(isPlainObject(at) && at.type === "null")) return false;
  }
  return record;
}

/** One place a resource holds text of a text fragment. */
export interface TextSite {
  readonly fragment: TextFragment;
  readonly path: ValuePath;
  readonly value: unknown;
  /** What `x-telo-text-values` declares at the slot: the values its reader
   *  formats the text with. Absent when the slot declares nothing. */
  readonly declaredValues?: Readonly<Record<string, unknown>>;
  /** What `x-telo-text-values-from` names, source by source in written order:
   *  a relative pointer's data schema (`undefined` when nothing is written
   *  there) and where it lies in the walked value, or a scope path, which only
   *  a reader of the CEL scope at the text can type. */
  readonly valuesFrom?: readonly TextValuesSource[];
}

/** One source of a text's values. */
export type TextValuesSource =
  | { readonly path: ValuePath; readonly schema: unknown }
  | { readonly scope: readonly string[] };

/** One written source of `x-telo-text-values-from`: a relative pointer from the
 *  object holding the text, or a scope path `<binding>[/<member>…]` naming a
 *  node of the CEL scope in force at the text. */
export type TextValuesSourceSpec =
  | { readonly relative: { readonly up: number; readonly segments: readonly string[] } }
  | { readonly scope: readonly string[] };

const SCOPE_PATH = /^[A-Za-z_][A-Za-z0-9_]*(\/[^/]+)*$/;

/** The sources `x-telo-text-values-from` names, in written order: one source or
 *  a non-empty list. Undefined when the value is malformed. */
export function textValuesSourcesOf(value: unknown): readonly TextValuesSourceSpec[] | undefined {
  const written = typeof value === "string" ? [value] : Array.isArray(value) && value.length > 0 ? value : undefined;
  if (!written) return undefined;
  const out: TextValuesSourceSpec[] = [];
  for (const entry of written) {
    const relative = relativePointerOf(entry);
    if (relative) out.push({ relative });
    else if (typeof entry === "string" && SCOPE_PATH.test(entry)) out.push({ scope: entry.split("/") });
    else return undefined;
  }
  return out;
}

/** One node holding a message's values, paired with the text it names. */
export interface TextValuesSite {
  /** Where the values are. */
  readonly path: ValuePath;
  readonly values: unknown;
  /** Where the paired text is, and what it holds. */
  readonly textPath: ValuePath;
  readonly text: unknown;
}

export interface TextWalkOptions {
  /** True for a value only known once evaluated (a tag in the analyzer, a compiled
   *  value in the kernel). The walk records it at a site and descends no further. */
  readonly isExpression: (value: unknown) => boolean;
  /** Resolves a non-local `$ref` (a named shape) to the shape and the document its
   *  own `#…` references resolve against. */
  readonly resolveRef?: NamedShapeResolver;
}

/** An expression met where text may lie beneath it: what it produces is text-bearing
 *  data typed by `schema`, whose `#…` references resolve against `root`. */
export interface TextExpressionSite {
  readonly path: ValuePath;
  readonly schema: Record<string, any>;
  readonly root: Record<string, any>;
}

export interface TextWalk {
  readonly texts: TextSite[];
  readonly values: TextValuesSite[];
  /** Expressions above a text site or a values pairing, by the schema node each
   *  fills — one per node, so a path a union reaches twice is listed twice. */
  readonly expressions: TextExpressionSite[];
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** True when `schema` reaches a text fragment or a values pairing anywhere — its
 *  `#…` references followed against `root`, a named shape assumed to — asked
 *  before a value is walked, since most kinds hold no text. Memoized. */
const declaresText = schemaReachGate(
  (node) =>
    isTextRecordSchema(node) ? false : textFragmentOf(node) !== undefined || TEXT_VALUES_FOR_ANNOTATION in node ? true : undefined,
  "assume",
);

/** The pointer's segments, or undefined for a value that is no JSON Pointer. */
export function pointerSegments(pointer: unknown): string[] | undefined {
  if (typeof pointer !== "string" || !pointer.startsWith("/")) return undefined;
  return pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** The values `x-telo-text-values` declares on a node, when it holds a map. */
export function declaredTextValuesOf(schema: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!isPlainObject(schema)) return undefined;
  const declared = schema[TEXT_VALUES_ANNOTATION];
  return isPlainObject(declared) ? declared : undefined;
}

/**
 * Whether a text fragment's schema admits `value` — judged from the fragment's
 * own data, never from a name: a string where a branch is a string, an object
 * only when it holds every required member of one closed object branch and no
 * member outside it. A value the fragment does not admit is no text site, so a
 * slot that is one alternative of a union beside an object shape (a text-with-values object)
 * leaves that shape to its own branch.
 */
export function fragmentAdmits(
  fragmentNode: Record<string, any>,
  value: unknown,
  root: Record<string, any>,
  resolveRef?: TextWalkOptions["resolveRef"],
): boolean {
  if (typeof value !== "string" && !isPlainObject(value)) return false;
  const keys = isPlainObject(value) ? Object.keys(value) : [];
  const seen = new Set<object>();
  const admits = (node: unknown, at: Record<string, any>): boolean => {
    if (!isPlainObject(node) || seen.has(node)) return false;
    seen.add(node);
    if (typeof node.$ref === "string") {
      const target = referenceTarget(node.$ref, at, resolveRef);
      if (target && admits(target.schema, target.root)) return true;
    }
    for (const union of ["anyOf", "oneOf"] as const) {
      if (Array.isArray(node[union]) && node[union].some((branch: unknown) => admits(branch, at))) return true;
    }
    const types = node.type === undefined ? [] : [node.type].flat();
    if (typeof value === "string") return types.includes("string");
    if (!types.includes("object")) return false;
    const properties = isPlainObject(node.properties) ? node.properties : {};
    const required: unknown[] = Array.isArray(node.required) ? node.required : [];
    if (!required.every((name) => typeof name === "string" && keys.includes(name))) return false;
    return node.additionalProperties !== false || keys.every((key) => key in properties);
  };
  return admits(fragmentNode, root);
}

/** A relative JSON pointer's parts, or undefined for a value that is none. */
export function relativePointerOf(pointer: unknown): { up: number; segments: string[] } | undefined {
  if (typeof pointer !== "string") return undefined;
  const match = /^(0|[1-9][0-9]*)(\/.*)?$/.exec(pointer);
  if (!match) return undefined;
  return { up: Number(match[1]), segments: match[2] ? pointerSegments(match[2])! : [] };
}

/** What `x-telo-text-values-from` names, each relative pointer read from the
 *  object holding the text (`up` levels out, then the pointer). Undefined when
 *  there is no annotation, or a pointer climbs past what the walk holds. */
function valuesFromAt(annotation: unknown, holder: Holder | undefined): TextSite["valuesFrom"] {
  const specs = textValuesSourcesOf(annotation);
  if (!specs) return undefined;
  const sources: TextValuesSource[] = [];
  for (const spec of specs) {
    if ("scope" in spec) {
      sources.push({ scope: spec.scope });
      continue;
    }
    let at = holder;
    for (let level = 0; level < spec.relative.up && at; level++) at = at.outer;
    if (!at) return undefined;
    let schema: unknown = at.value;
    for (const segment of spec.relative.segments) schema = isPlainObject(schema) ? schema[segment] : undefined;
    sources.push({ path: [...at.path, ...spec.relative.segments], schema });
  }
  return sources;
}

/**
 * Every text site and every values pairing `data` holds, read off the value/schema
 * co-walk (`value-schema-walk.ts`): each `oneOf` / `anyOf` branch the value can
 * hold (never one it definitely cannot), a named shape through `resolveRef`. A
 * site is not descended into, and neither is an expression — listed instead when
 * text may lie beneath it — a non-plain value (a live instance) or a value no
 * branch declares. Of an expansion construct written in `data` — a dependency's
 * document, which no configuration expands — every branch is walked.
 */
export function textSites(
  schema: Record<string, any>,
  data: unknown,
  options: TextWalkOptions,
  root: Record<string, any> = schema,
): TextWalk {
  const texts = new Map<string, TextSite>();
  const values = new Map<string, TextValuesSite>();
  const expressions: TextExpressionSite[] = [];
  /** The first value an annotation takes along the node and the `$ref`s leading to it. */
  const carried = (visit: SchemaVisit, read: (node: Record<string, any>) => unknown): unknown => {
    for (let at: SchemaVisit | undefined = visit; at; at = at.referrer) {
      const found = read(at.node);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  walkValueSchema(
    schema,
    data,
    {
      resolveRef: options.resolveRef,
      reaches: (node, at) => declaresText(node, at),
      standing: (value, path) => {
        if (options.isExpression(value)) return [];
        const branches = writtenBranches(value, path);
        return branches.length > 0 ? branches : undefined;
      },
      visit: (visit) => {
        const { node, root, value, path, holder } = visit;
        if (visit.excluded || isTextRecordSchema(node)) return "stop";
        const fragment = textFragmentOf(node);
        if (fragment !== undefined) {
          const at = renderValuePath(path);
          const admitted =
            visit.boundary ||
            fragmentAdmits(node, path.length === 0 ? siteValueOf({ path, value }) : value, root, options.resolveRef);
          if (admitted && !texts.has(at)) {
            const declaredValues = carried(visit, declaredTextValuesOf) as TextSite["declaredValues"];
            const valuesFrom = valuesFromAt(
              carried(visit, (node) => node[TEXT_VALUES_FROM_ANNOTATION]),
              holder,
            );
            texts.set(at, {
              fragment,
              path,
              value,
              ...(declaredValues ? { declaredValues } : {}),
              ...(valuesFrom ? { valuesFrom } : {}),
            });
          }
          return "stop";
        }
        const pairing = pointerSegments(node[TEXT_VALUES_FOR_ANNOTATION]);
        if (pairing && holder && !values.has(renderValuePath(path))) {
          let text: unknown = holder.value;
          for (const segment of pairing) text = isPlainObject(text) ? text[segment] : undefined;
          values.set(renderValuePath(path), { path, values: value, textPath: [...holder.path, ...pairing], text });
        }
        if (visit.boundary && declaresText(node, root)) expressions.push({ path, schema: node, root });
      },
    },
    root,
  );
  return { texts: [...texts.values()], values: [...values.values()], expressions };
}

/** What a text site holds as its fragment's value: at a resource's root — a kind
 *  whose whole schema is the fragment — what its author wrote beside `kind` and
 *  `metadata`. */
export function siteValueOf(site: Pick<TextSite, "path" | "value">): unknown {
  if (site.path.length > 0 || !isPlainObject(site.value)) return site.value;
  const { kind, metadata, ...fields } = site.value;
  return fields;
}

/** True when `schema` reaches the `TextCatalog` fragment — its `#…` references
 *  followed against `root`, a named shape through `resolveRef`. Memoized. */
const reachesTextCatalog = schemaReachGate(
  (node) => (textFragmentOf(node) === TEXT_CATALOG_FRAGMENT ? true : undefined),
  "follow",
);

/** Where an expression stands ABOVE a `TextCatalog` slot: a catalog it produced
 *  would be computed, which a catalog never is. One at the slot is the catalog's
 *  own judgement's. Each path once, in walk order. */
export function catalogsComputedAbove(walk: TextWalk, options: TextWalkOptions): ValuePath[] {
  const out = new Map<string, ValuePath>();
  for (const expression of walk.expressions) {
    const at = renderValuePath(expression.path);
    if (!out.has(at) && reachesTextCatalog(expression.schema, expression.root, options.resolveRef)) {
      out.set(at, expression.path);
    }
  }
  return [...out.values()];
}

/** Every value inside `value` that `isExpression` holds, with its path below it —
 *  plain containers only. */
export function expressionsWithin(
  value: unknown,
  isExpression: (value: unknown) => boolean,
  path: ValuePath = [],
): { path: ValuePath; value: unknown }[] {
  if (isExpression(value)) return [{ path, value }];
  if (Array.isArray(value)) return value.flatMap((item, index) => expressionsWithin(item, isExpression, [...path, index]));
  if (isPlainObject(value)) {
    return Object.entries(value).flatMap(([key, child]) => expressionsWithin(child, isExpression, [...path, key]));
  }
  return [];
}
