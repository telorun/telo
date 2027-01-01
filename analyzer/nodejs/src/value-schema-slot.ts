/**
 * The single reader of `x-telo-value-schema-from`: which value slots of a kind
 * name a type field, the values a manifest holds at each, and the types a
 * location names.
 *
 * Read forward by the value-schema check and the kernel's literal decoding
 * (`derived-slots.ts`), in reverse by the contract an undeclared type field
 * implies (`value-derived-contract.ts`), and inside an invocation contract by
 * the contract resolver both halves share (`invocation-contract.ts`). One
 * reader, so no two of them disagree about what the annotation marks or where
 * its location leads.
 */
import { heldIndices } from "./held-items.js";
import {
  appendConcreteKey,
  concretePathOf,
  isCompiledValue,
  parseConcretePath,
  parseFieldPath,
  readValueTypeSlot,
  X_TELO_TYPE as X_TELO_TYPE_KEYWORD,
  type FieldPathSegment,
} from "@telorun/sdk";
import { evalPathAsFieldPath, evalPathOfScope } from "./eval-paths.js";
import { isFrozenSchema } from "./frozen-kind-schema.js";
import { isTaggedSentinel } from "@telorun/templating";
import { isRefSlot, readRefSlot } from "./ref-slot.js";
import { setOwnProperty } from "./own-property.js";
import { resolveSchemaPointer } from "./manifest-navigation.js";
import {
  declarationAtReference,
  declarationContractOf,
  declarationValuesAt,
  PROJECTION_FROM,
  readPlaceAt,
  type DeclarationValue,
  type ProjectionScope,
  type ProjectionTrail,
} from "./schema-projection.js";
import { schemaSynthesisFor, type SchemaSynthesis, type SynthesisHost } from "./synthesized-schema.js";
import { schemaAtTypePath } from "./type-path.js";
import { followSchemaReferences, type NamedShapeLookup } from "./schema-reference.js";
import { conditionJudgement, valueConditionProblem, type ValueCondition, type ValueConditionGrammar } from "./value-condition.js";
import {
  enclosingKeys,
  fieldPlace,
  placeAt,
  pointerReads,
  READS_IDENTITY,
  type ReadPlace,
  type ReadReporter,
  type ReferentPlace,
  type ReferentReads,
} from "./read-place.js";

const VALUE_SCHEMA_ANNOTATION = "x-telo-value-schema-from";

/**
 * Which member of each reached type the annotated node's value must satisfy: a
 * Relative JSON Pointer from the annotated node — `up` levels out, then its key
 * (`#`) or the string at `pointer` beneath it — or an absolute JSON Pointer
 * (`absolute`) read from the declaration holding each reached type.
 */
export type ValueSchemaMember = RelativeValueSchemaMember | { readonly absolute: readonly string[] };

/** A member named relative to the annotated node. */
export type RelativeValueSchemaMember =
  | { readonly up: number; readonly key: true }
  | { readonly up: number; readonly pointer: readonly string[] };

/** One condition of a location's `when`: what the value at `segments`, read from
 *  the declaration the location is read from, must pass. */
export interface LocationCondition extends ValueCondition {
  /** As written, for a message. */
  readonly pointer: string;
  readonly segments: readonly string[];
  /** How many leading segments it shares with the location: a `*` among them is
   *  the element the location stands on. */
  readonly shared: number;
}

/** One location as read — or why it cannot be — with the location as written. */
export type ValueSchemaLocation =
  | {
      readonly raw: unknown;
      readonly segments: readonly string[];
      readonly member?: ValueSchemaMember;
      /** The location asks for a type only where every one of them holds. */
      readonly when?: readonly LocationCondition[];
    }
  | { readonly raw: unknown; readonly invalid: string };

const decodeSegment = (segment: string) => segment.replace(/~1/g, "/").replace(/~0/g, "~");

/** A named shape read as the host reads a type field naming it, where the host
 *  holds no lookup of its own. */
function shapeLookupOf(host: ValueSchemaHost, holder: Record<string, any>): NamedShapeLookup {
  return (id) => {
    const schema = host.typeSchemaOf({ $ref: id }, holder);
    return schema && typeof schema === "object" ? (schema as Record<string, any>) : undefined;
  };
}

/** What folding a declaration's synthesizing nodes reads from a host. */
export function synthesisHostOf(host: ValueSchemaHost): SynthesisHost {
  return {
    kindSchemaOf: (declaration, scope) => {
      if (typeof declaration.kind !== "string") return undefined;
      const definition = host.scope.resolveDefinition(declaration.kind, scope);
      if (!definition) return undefined;
      const schema = host.scope.effectiveKind?.(definition)?.schema ?? definition.schema;
      return schema && typeof schema === "object" ? (schema as Record<string, any>) : undefined;
    },
    shapesFor: (declaration) => host.shapes ?? shapeLookupOf(host, declaration),
    declarationAt: (value, holder) => declarationAtReference(value, holder, host.scope),
    typeSchemaOf: (value, holder) => host.typeSchemaOf(value, holder),
    contractOf: (declaration, direction) => declarationContractOf(declaration, direction, host.scope),
  };
}

/** The fold every reader through `host` shares, memoized per projection scope. */
export function synthesisOf(host: ValueSchemaHost): SchemaSynthesis {
  return schemaSynthesisFor(host.scope, () => synthesisHostOf(host));
}

/** A member as written, or undefined when it is none: a Relative JSON Pointer
 *  (a non-negative integer, then `#` or a non-empty JSON Pointer), or a
 *  non-empty absolute JSON Pointer. */
export function readValueSchemaMember(raw: unknown): ValueSchemaMember | undefined {
  if (typeof raw !== "string") return undefined;
  if (/^(?:\/[^/]+)+$/.test(raw)) return { absolute: raw.slice(1).split("/").map(decodeSegment) };
  const parsed = /^(0|[1-9][0-9]*)(#|(?:\/[^/]+)+)$/.exec(raw);
  if (!parsed) return undefined;
  const up = Number(parsed[1]);
  if (parsed[2] === "#") return { up, key: true };
  return { up, pointer: parsed[2]!.slice(1).split("/").map(decodeSegment) };
}

/** The segments of a JSON Pointer from the declaration's root, or undefined where
 *  `raw` is none or one of its segments is empty. */
function pointerSegments(raw: unknown): string[] | undefined {
  if (typeof raw !== "string" || !raw.startsWith("/")) return undefined;
  const segments = raw.slice(1).split("/").map(decodeSegment);
  return segments.some((segment) => segment.length === 0) ? undefined : segments;
}

const CONDITION_GRAMMAR: ValueConditionGrammar = {
  reads: (at) => pointerSegments(at) !== undefined,
  at: "a JSON Pointer from the declaration's root ('/options/mode')",
  makes: "the condition hold",
};

/** The `when` of the location `segments`, or why it is none. */
function readLocationConditions(
  raw: unknown,
  segments: readonly string[],
): { readonly when: readonly LocationCondition[] } | { readonly invalid: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { invalid: "`when` is a list of at least one condition, each '{ at, matches, absent }'." };
  }
  const when: LocationCondition[] = [];
  for (const [index, written] of raw.entries()) {
    const problem = valueConditionProblem(written, CONDITION_GRAMMAR);
    if (problem) return { invalid: `\`when[${index}]\`: ${problem}.` };
    const { at, matches, absent } = written as { at: string; matches?: Record<string, any>; absent: boolean };
    const own = pointerSegments(at)!;
    let shared = 0;
    while (shared < own.length && own[shared] === segments[shared]) shared++;
    if (own.includes("*", shared)) {
      return {
        invalid:
          `\`when[${index}]\`: 'at' (\`${at}\`) holds a '*' past the part it shares with \`from\`, so it names no ` +
          `one value: a '*' both hold is the same element, and any other segment names one field.`,
      };
    }
    when.push({ pointer: at, segments: own, shared, matches, absent });
  }
  return { when };
}

/**
 * Every location an annotation names, in written order, relative to the
 * declaration. A location is a bare field name, or a JSON Pointer from its root
 * in which a `*` segment ranges over every item of a list or value of a map; or
 * `{ from, member?, when? }`, the same location with the member of each reached
 * type the value must satisfy and the conditions it asks for anything under. A list names several, every type each reaches holding at
 * once; a single location is a list of one. Undefined when the annotation is
 * absent.
 */
export function readValueSchemaLocations(raw: unknown): ValueSchemaLocation[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return [readValueSchemaLocation(raw)];
  if (raw.length === 0) {
    return [{ raw, invalid: `'${VALUE_SCHEMA_ANNOTATION}' as a list names at least one location.` }];
  }
  return raw.map((element, index) => {
    const location = Array.isArray(element)
      ? { raw: element, invalid: `a list element is one location, not a list of them.` }
      : readValueSchemaLocation(element);
    if (!("invalid" in location)) return location;
    return {
      raw: element,
      invalid: `element ${index} of the list (\`${describeValueSchemaLocation(element)}\`): ${location.invalid}`,
    };
  });
}

/** One location as written, a list element or the whole annotation. */
function readValueSchemaLocation(raw: unknown): ValueSchemaLocation {
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    const { from, member, when, ...rest } = raw as Record<string, unknown>;
    const extra = Object.keys(rest);
    if (extra.length > 0) {
      return { raw, invalid: `'${VALUE_SCHEMA_ANNOTATION}' takes \`from\`, \`member\` and \`when\`; '${extra[0]}' is none of them.` };
    }
    if (from === undefined) {
      return { raw, invalid: `'${VALUE_SCHEMA_ANNOTATION}' in its object form names a location under \`from\`.` };
    }
    const location = readValueSchemaLocation(from);
    if ("invalid" in location) return { raw, invalid: location.invalid };
    const conditions = when === undefined ? undefined : readLocationConditions(when, location.segments);
    if (conditions && "invalid" in conditions) return { raw, invalid: conditions.invalid };
    if (conditions && member === undefined) return { raw, segments: location.segments, ...conditions };
    const read = readValueSchemaMember(member);
    if (!read) {
      return {
        raw,
        invalid:
          `\`member\` names a property of the type at \`from\`: a Relative JSON Pointer from the ` +
          `annotated node — a non-negative integer, then '#' (that node's own key) or a JSON ` +
          `Pointer to the string naming it, '0#' for a map value's own key — or a JSON Pointer ` +
          `from the root of the declaration holding the type ('/key').`,
      };
    }
    return { raw, segments: location.segments, member: read, ...conditions };
  }
  if (typeof raw !== "string" || raw.length === 0) {
    return {
      raw,
      invalid: `'${VALUE_SCHEMA_ANNOTATION}' is a field name, a JSON Pointer from the declaration, or a list of them.`,
    };
  }
  if (!raw.startsWith("/")) return { raw, segments: [raw] };
  const segments = raw.slice(1).split("/").map(decodeSegment);
  if (segments.some((segment) => segment.length === 0)) {
    return { raw, invalid: `'${raw}' holds an empty segment; a pointer names one field or '*' per segment.` };
  }
  return { raw, segments };
}

/** `segments` of a location beneath the path `base`, a `*` written as the
 *  eval-path wildcard. */
export function locationPath(segments: readonly string[], base = ""): string {
  return segments.reduce((out, segment) => {
    if (segment === "*") return out ? `${out}.*` : "*";
    return /^(0|[1-9]\d*)$/.test(segment) ? `${out}[${segment}]` : appendConcreteKey(out, segment);
  }, base);
}

/** The annotation written, or one of its locations, as a message quotes it. */
export function describeValueSchemaLocation(raw: unknown): string {
  if (Array.isArray(raw)) return `[${raw.map(describeValueSchemaLocation).join(", ")}]`;
  if (raw !== null && typeof raw === "object") {
    const { from, member, when } = raw as Record<string, unknown>;
    const conditions = Array.isArray(when) ? when.map((each) => String((each as { at?: unknown } | null)?.at)) : undefined;
    return (
      `{ from: ${String(from)}${when !== undefined && member === undefined ? "" : `, member: ${String(member)}`}` +
      `${when === undefined ? "" : `, when: ${conditions ? `[${conditions.join(", ")}]` : String(when)}`} }`
    );
  }
  return String(raw);
}

/** What resolving a location needs from its host. */
export interface ValueSchemaHost {
  /** How a location crosses a reference: the reach the host's projections use. */
  readonly scope: ProjectionScope;
  /** The JSON Schema the type field value `value` names, read in the scope of
   *  the declaration holding it. */
  typeSchemaOf(value: unknown, holder: Record<string, any>): Record<string, any> | undefined;
  /** The named shapes a location's type tail reads through. */
  readonly shapes?: NamedShapeLookup;
}

/** One type an annotation's locations reach, and the member of it the value
 *  must satisfy when its location names one. */
export interface ValueSchemaReach {
  readonly schema: Record<string, any>;
  readonly member?: ValueSchemaMember;
  /** For an absolute member, the property name read from the declaration
   *  holding this type. */
  readonly memberName?: string;
  /** The type a synthesizing node computed: one self-contained document, so a
   *  contract holds it in place rather than by a reference into its root. */
  readonly synthesized?: true;
  /** Every place a location names this type at, each `*` over its items or values
   *  resolved (`handlers.audit.handler.contextType`). */
  readonly askedAt: readonly string[];
}

/** Every type the locations `from` names reach from `declaration`, each with its
 *  location's member — an absolute one read from that type's own holder. A
 *  location that reaches nothing, a value naming no type, an absolute member
 *  naming nothing, or a location that cannot be read contributes nothing. */
export function valueSchemaTypes(
  declaration: Record<string, any>,
  from: unknown,
  host: ValueSchemaHost,
): ValueSchemaReach[] {
  const reaches: ValueSchemaReach[] = [];
  for (const location of readValueSchemaLocations(from) ?? []) {
    if ("invalid" in location) continue;
    const values = declarationValuesAt(declaration, location.segments, host.scope);
    addReachedTypes(reaches, values, location.member, host, whereHolding(declaration, location.when, values, host));
  }
  return reaches;
}

/** The values among `values`, which a location carrying `when` reached from
 *  `declaration`, it asks for a type at: every one where it carries none. `trail`
 *  names the import each library on the way was entered through. */
export function whereHolding(
  declaration: Record<string, any>,
  when: readonly LocationCondition[] | undefined,
  values: readonly DeclarationValue[],
  host: ValueSchemaHost,
  trail?: ProjectionTrail,
): ReadonlySet<DeclarationValue> | undefined {
  if (!when) return undefined;
  return new Set(
    values.filter((found) =>
      // Each is judged whatever another said: which conditions are asked never
      // depends on a verdict (`withConditions`).
      when.map((condition) => conditionHolds(declaration, condition, found.matched ?? [], host, trail)).every((held) => held === true),
    ),
  );
}

/** Whether `condition` holds at the element `matched` stands on; undefined where
 *  the value it reads is not known here. */
function conditionHolds(
  declaration: Record<string, any>,
  condition: LocationCondition,
  matched: readonly (string | number)[],
  host: ValueSchemaHost,
  trail: ProjectionTrail | undefined,
): boolean | undefined {
  const keys = condition.segments.map((segment, i) => (i < condition.shared ? (matched[i] ?? segment) : segment));
  const found = readPlaceAt(declaration, keys, host.scope, trail);
  if (!found) return undefined;
  let value: unknown;
  if ("type" in found) {
    const type = host.typeSchemaOf(found.type, found.holder);
    if (!type || typeof type !== "object") return undefined;
    value = schemaAtTypePath(type, found.tail, host.shapes ?? shapeLookupOf(host, found.holder));
  } else value = found.value;
  return conditionJudgement(condition, value, (present, schema) => {
    const { verdict } = host.scope.conditions({ kind: "value", value: present, schema, shapes: "none", unknown: "open" });
    return verdict === "accepts" ? true : verdict === "refuses" ? false : undefined;
  });
}

/** The types the values one location reached name, each with that location's
 *  `member` — {@link valueSchemaTypes} for a reader that walked it itself. */
export function reachedTypesOf(
  values: readonly DeclarationValue[],
  member: ValueSchemaMember | undefined,
  host: ValueSchemaHost,
): ValueSchemaReach[] {
  const reaches: ValueSchemaReach[] = [];
  addReachedTypes(reaches, values, member, host);
  return reaches;
}

function addReachedTypes(
  reaches: ValueSchemaReach[],
  values: readonly DeclarationValue[],
  member: ValueSchemaMember | undefined,
  host: ValueSchemaHost,
  /** The values a type is asked for at; every one when absent. */
  asking?: ReadonlySet<DeclarationValue>,
): void {
  for (const found of values) {
    // A value at a node carrying `x-telo-synthesized-schema` — a reference
    // included, read whole — stands for the schema its expression computes;
    // any other value names its type.
    const synthesized =
      !found.typeTail?.length && found.at !== undefined
        ? synthesisOf(host).schemaAt(found.holder, concreteSegments(found.at))
        : undefined;
    const typed = synthesized ?? host.typeSchemaOf(found.value, found.holder);
    const schema =
      typed && typeof typed === "object" && found.typeTail?.length
        ? schemaAtTypePath(typed, found.typeTail, host.shapes ?? shapeLookupOf(host, found.holder))
        : typed;
    if (!schema || typeof schema !== "object") continue;
    const memberName =
      member && "absolute" in member
        ? absoluteMemberName(found.declaration ?? found.holder, member.absolute, host.scope)
        : undefined;
    if (member && "absolute" in member && memberName === undefined) continue;
    // Read whatever the conditions said, for the reason `whereHolding` judges each.
    if (asking && !asking.has(found)) continue;
    const place = found.matched ? [locationPath(found.typeTail ?? [], concretePathOf(found.matched))] : [];
    const known = reaches.findIndex((r) => r.schema === schema && r.member === member && r.memberName === memberName);
    if (known >= 0) {
      reaches[known] = { ...reaches[known]!, askedAt: [...new Set([...reaches[known]!.askedAt, ...place])] };
      continue;
    }
    reaches.push({
      schema,
      askedAt: place,
      member,
      ...(memberName !== undefined ? { memberName } : {}),
      ...(synthesized !== undefined && schema === synthesized ? { synthesized: true } : {}),
    });
  }
}

/**
 * The property name an absolute member names in `holder`: the string at
 * `pointer` as written, else — the field absent — the `default:` the holder's
 * kind declares there in its effective author schema. Undefined for anything
 * else, a computed value included.
 */
function absoluteMemberName(
  holder: Record<string, any>,
  pointer: readonly string[],
  scope: ProjectionScope,
): string | undefined {
  let node: unknown = holder;
  for (const segment of pointer) {
    if (!node || typeof node !== "object" || isTaggedSentinel(node) || isCompiledValue(node)) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  if (typeof node === "string") return node;
  if (node !== undefined || typeof holder.kind !== "string") return undefined;
  const definition = scope.resolveDefinition(holder.kind, holder);
  if (!definition) return undefined;
  const schema = (scope.effectiveKind?.(definition)?.schema ?? definition.schema) as Record<string, any> | undefined;
  const declared = schema ? declaredNodeAt(schema, schema, pointer) : undefined;
  return typeof declared?.default === "string" ? declared.default : undefined;
}

/** The schema node `pointer` names beneath `start` through `properties`, each
 *  document-local `$ref` of `root` followed; undefined where none is declared. */
function declaredNodeAt(
  start: Record<string, any>,
  root: Record<string, any>,
  pointer: readonly string[],
): Record<string, any> | undefined {
  let node: Record<string, any> | undefined = start;
  for (const segment of pointer) {
    node = localTarget(node, root);
    const next = (node?.properties as Record<string, unknown> | undefined)?.[segment];
    node = next && typeof next === "object" ? (next as Record<string, any>) : undefined;
    if (!node) return undefined;
  }
  return localTarget(node, root);
}

/** Keywords whose value is data, never a schema. */
const DATA_KEYWORDS: ReadonlySet<string> = new Set(["default", "const", "enum", "examples"]);

/** Keywords whose value maps NAMES to schemas: a key beneath one is a name an
 *  author chose, whatever it spells — a property named `default` is a schema,
 *  the `default` keyword beside it is data. */
const NAME_MAP_KEYWORDS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "dependencies",
]);

/** One schema directly beneath a schema node: the keyword holding it, and the
 *  name or index it sits at when the keyword holds several. */
export interface SchemaChild {
  readonly keyword: string;
  readonly at?: string | number;
  readonly schema: Record<string, any>;
}

const isSchemaNode = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * The schemas directly beneath `node` — the one traversal every reader of the
 * annotation walks, so typing a node and judging its annotation cannot disagree
 * about where a schema is. A keyword position is told from a name position: the
 * value of `default` / `const` / `enum` / `examples` is data and holds no
 * schema, while an entry of a name map is a schema whatever it is called.
 */
export function schemaChildren(node: Record<string, any>): SchemaChild[] {
  const out: SchemaChild[] = [];
  for (const [keyword, value] of Object.entries(node)) {
    if (keyword === X_TELO_TYPE_KEYWORD && isSchemaNode(value)) {
      // A value type's element argument is a schema: the items a stream yields.
      for (const parameter of readValueTypeSlot({ [X_TELO_TYPE_KEYWORD]: value })?.entry?.parameters ?? []) {
        if (parameter.element && isSchemaNode(value[parameter.name])) out.push({ keyword, at: parameter.name, schema: value[parameter.name] });
      }
      continue;
    }
    if (keyword.startsWith("x-telo-") || DATA_KEYWORDS.has(keyword)) continue;
    if (Array.isArray(value)) {
      value.forEach((schema, at) => {
        if (isSchemaNode(schema)) out.push({ keyword, at, schema });
      });
    } else if (!isSchemaNode(value)) {
      continue;
    } else if (NAME_MAP_KEYWORDS.has(keyword)) {
      for (const [at, schema] of Object.entries(value)) {
        if (isSchemaNode(schema)) out.push({ keyword, at, schema });
      }
    } else {
      out.push({ keyword, schema: value });
    }
  }
  return out;
}

/** `node` with each child schema replaced by what `map` returns for it, and
 *  `node` itself when none moved. */
function withSchemaChildren(
  node: Record<string, any>,
  map: (child: Record<string, any>) => Record<string, any>,
): Record<string, any> {
  let out: Record<string, any> | undefined;
  for (const { keyword, at, schema } of schemaChildren(node)) {
    const next = map(schema);
    if (next === schema) continue;
    out ??= { ...node };
    if (at === undefined) {
      out[keyword] = next;
      continue;
    }
    if (out[keyword] === node[keyword]) {
      out[keyword] = Array.isArray(node[keyword]) ? [...node[keyword]] : { ...node[keyword] };
    }
    out[keyword][at] = next;
  }
  return out ?? node;
}

/** The reserved root-level `$defs` key a reached type is carried under. */
const REACHED_TYPE_KEY = "telo:value-schema-from:";

/** The key a map value of a contract is typed under: every key. */
const MAP_VALUE = "\0map";

/**
 * A contract schema with every annotated node typed by the declaration it is
 * bound to: the node keeps its own keywords and every type its location names
 * must hold as well (`allOf`).
 *
 * Each reached type is its own document, so it is carried WHOLE under a reserved
 * `$defs` entry of the contract's root and referenced from the node, with its
 * document-local references rebased onto that entry — spliced into the node
 * instead, a type's `#/$defs/…` would resolve against the contract.
 *
 * Structural, and a schema no location typed is returned by IDENTITY — the
 * contract then says what it says without the annotation, and a validator
 * memoized on the schema object stays warm.
 */
export function resolveContractValueSchemas(
  schema: unknown,
  declaration: Record<string, any> | undefined,
  host: ValueSchemaHost,
): unknown {
  if (!declaration || !isSchemaNode(schema) || !carriesAnnotation(schema)) return schema;
  const taken = new Set(Object.keys(isSchemaNode(schema.$defs) ? schema.$defs : {}));
  const reached = new Map<object, string>();
  const entryOf = (type: Record<string, any>): string => {
    let key = reached.get(type);
    if (key !== undefined) return key;
    let index = reached.size;
    do key = `${REACHED_TYPE_KEY}${index++}`;
    while (taken.has(key));
    taken.add(key);
    reached.set(type, key);
    return key;
  };

  const refTo = (type: Record<string, any>, pointer = "") => ({
    $ref: `#/$defs/${pointerSegment(entryOf(type))}${pointer}`,
  });
  // What one reached type requires of the node: the type itself, or with a
  // `member`, the property an absolute member read off the type's holder names,
  // or the property its key names — at a fixed key that property. A map's
  // values are typed on the map (`mapConjuncts`); a member any other place names
  // is data, unknown to a contract, and contributes nothing.
  const askedAt = new Map<object, readonly string[]>();
  const asked = (conjunct: Record<string, any> | undefined, reach: ValueSchemaReach): Record<string, any> | undefined => {
    if (conjunct && reach.askedAt.length > 0) askedAt.set(conjunct, [...new Set([...(askedAt.get(conjunct) ?? []), ...reach.askedAt])]);
    return conjunct;
  };
  const conjunct = (
    { schema: type, member, memberName, synthesized }: ValueSchemaReach,
    key: string | undefined,
  ): Record<string, any> | undefined => {
    // Held in place, it stays readable where a reader detaches the node from
    // the contract's root (a stream's item).
    if (!member && synthesized) return type;
    if (!member) return refTo(type);
    if ("absolute" in member) {
      const pointer = memberPointerOf(type, memberName!);
      return pointer === undefined ? undefined : refTo(type, pointer);
    }
    if (!("key" in member) || member.up !== 0 || key === undefined || key === MAP_VALUE) return undefined;
    const pointer = memberPointerOf(type, key);
    return pointer === undefined ? undefined : refTo(type, pointer);
  };
  // What a map's values keyed by their own key require of the map: each key is
  // a property of every reached type, its value that property.
  const mapConjuncts = (map: Record<string, any>): Record<string, any>[] =>
    mapValueSchemas(map).flatMap(({ value, pattern }) =>
      valueSchemaTypes(declaration, value[VALUE_SCHEMA_ANNOTATION], host)
        .filter(({ member }) => member !== undefined && "key" in member && member.up === 0)
        .map((reach) => {
          const { schema: type } = reach;
          return asked(keyedMapSchema(type, map, pattern, (name) => refTo(type, memberPointerOf(type, name))), reach);
        })
        .filter((c): c is Record<string, any> => c !== undefined),
    );
  const typed = (node: Record<string, any>, key?: string): Record<string, any> => {
    let walked = node;
    for (const child of schemaChildren(node)) {
      const childKey =
        child.keyword === "properties" && typeof child.at === "string"
          ? child.at
          : child.keyword === "additionalProperties" || child.keyword === "patternProperties"
            ? MAP_VALUE
            : undefined;
      const next = typed(child.schema, childKey);
      if (next === child.schema) continue;
      if (walked === node) walked = { ...node };
      if (child.at === undefined) {
        setOwnProperty(walked, child.keyword, next);
        continue;
      }
      if (walked[child.keyword] === node[child.keyword]) {
        setOwnProperty(walked, child.keyword, Array.isArray(node[child.keyword]) ? [...node[child.keyword]] : { ...node[child.keyword] });
      }
      setOwnProperty(walked[child.keyword], child.at, next);
    }
    const conjuncts = [
      ...valueSchemaTypes(declaration, node[VALUE_SCHEMA_ANNOTATION], host)
        .map((reach) => asked(conjunct(reach, key), reach))
        .filter((c): c is Record<string, any> => c !== undefined),
      ...mapConjuncts(node),
    ];
    if (conjuncts.length === 0) return walked;
    const { [VALUE_SCHEMA_ANNOTATION]: _dropped, ...rest } = walked;
    return {
      ...rest,
      allOf: [...(Array.isArray(rest.allOf) ? rest.allOf : []), ...conjuncts],
    };
  };

  const root = typed(schema);
  if (askedAt.size > 0) contractDemands.set(root, askedAt);
  if (reached.size === 0) return root;
  const defs: Record<string, any> = { ...(isSchemaNode(root.$defs) ? root.$defs : {}) };
  for (const [type, key] of reached) defs[key] = rebasedType(type as Record<string, any>, key);
  const contract = { ...root, $defs: defs };
  contractDemands.set(contract, askedAt);
  return contract;
}

/** Per contract {@link resolveContractValueSchemas} typed: each conjunct it added,
 *  and the places of the declaration asking for it. */
const contractDemands = new WeakMap<object, ReadonlyMap<object, readonly string[]>>();

/**
 * The places of the declaration a contract is bound to whose types ask for the
 * member `missing` names, a JSON Pointer into the value the contract judges —
 * none for a member the contract itself requires, or a contract typed from
 * nothing. `shapes` answers the named shapes a type references.
 */
export function placesAskingFor(
  contract: Record<string, any>,
  missing: string,
  shapes: NamedShapeLookup | undefined,
): string[] {
  const demands = contractDemands.get(contract);
  if (!demands) return [];
  const keys = missing.split("/").slice(1).map(decodeSegment);
  const member = keys.pop();
  if (member === undefined) return [];
  interface At {
    readonly node: Record<string, any>;
    readonly document: Record<string, any> | undefined;
    readonly asked: readonly string[];
  }
  // A node with every node that holds of the same value: what it references and
  // each part of it.
  const holding = (from: readonly At[]): At[] => {
    const out: At[] = [];
    // Once per place asking: one shape may be required through several types.
    const seen = new Map<object, Set<readonly string[]>>();
    const visit = ({ node: written, document, asked: inherited }: At): void => {
      const asked = demands.get(written) ?? inherited;
      const followed = followSchemaReferences(written, document, shapes);
      const at: At = { node: followed.node, document: followed.document, asked };
      const known = seen.get(at.node) ?? new Set();
      if (known.has(asked)) return;
      seen.set(at.node, known.add(asked));
      out.push(at);
      for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
        const parts = at.node[keyword];
        if (Array.isArray(parts)) for (const node of parts) if (isSchemaNode(node)) visit({ node, document: at.document, asked });
      }
    };
    for (const at of from) visit(at);
    return out;
  };
  let here = holding([{ node: contract, document: contract, asked: [] }]);
  for (const key of keys) {
    here = holding(
      here.flatMap(({ node, document, asked }) => {
        const below = isSchemaNode(node.properties) ? node.properties[key] : undefined;
        const next = isSchemaNode(below) ? [below] : [...schemasBelow(node, key), ...(isSchemaNode(node.items) ? [node.items] : [])];
        return next.map((each) => ({ node: each, document, asked }));
      }),
    );
  }
  const requiring = here.filter(({ node }) => Array.isArray(node.required) && node.required.includes(member));
  return [...new Set(requiring.flatMap(({ asked }) => asked))];
}

/** The sentence a refusal of a missing member appends about the places asking for
 *  it, `of` naming the declaration holding them; undefined where none is known. */
export function askedForSentence(member: string, places: readonly string[], of?: string): string | undefined {
  if (places.length === 0) return undefined;
  return `'${member}' is asked for at ${places.map((place) => `'${place}'`).join(", ")}${of ? ` of ${of}` : ""}.`;
}

/**
 * A contract as read where the declaration it binds to is known by its kind
 * alone: each node it derives from that declaration — a projection, or a type a
 * location of it names — is open, since what it holds is not known here.
 * Returned by identity where nothing derives.
 */
export function withDerivedPartsOpen(schema: Record<string, any>): Record<string, any> {
  if (schema[PROJECTION_FROM] !== undefined || schema[VALUE_SCHEMA_ANNOTATION] !== undefined) return {};
  return withSchemaChildren(schema, withDerivedPartsOpen);
}

const pointerSegment = (key: string): string => key.replace(/~/g, "~0").replace(/\//g, "~1");

/** The value schemas of a map node carrying the annotation: its
 *  `additionalProperties`, and each `patternProperties` entry with its pattern. */
function mapValueSchemas(map: Record<string, any>): Array<{ value: Record<string, any>; pattern?: string }> {
  const out: Array<{ value: Record<string, any>; pattern?: string }> = [];
  if (isSchemaNode(map.additionalProperties) && map.additionalProperties[VALUE_SCHEMA_ANNOTATION] !== undefined) {
    out.push({ value: map.additionalProperties });
  }
  for (const [pattern, value] of Object.entries(isSchemaNode(map.patternProperties) ? map.patternProperties : {})) {
    if (isSchemaNode(value) && value[VALUE_SCHEMA_ANNOTATION] !== undefined) out.push({ value, pattern });
  }
  return out;
}

/** Whether `name` matches a JSON Schema `pattern`; one no engine reads matches
 *  nothing. */
function matchesPattern(pattern: string, name: string): boolean {
  try {
    return new RegExp(pattern, "u").test(name);
  } catch {
    return false;
  }
}

/**
 * What a map's values keyed by their own key require of the map `map`: the
 * values one of its value schemas governs — `additionalProperties`, or the
 * `patternProperties` entry at `pattern` — are each keyed by a property of
 * `type` and hold `valueOf(name)`; a governed key naming no property is
 * refused. A key the map's own schema fixes keeps its own reading. Undefined
 * for a type declaring no properties at its root, whose keys name nothing.
 */
export function keyedMapSchema(
  type: Record<string, any>,
  map: Record<string, any>,
  pattern: string | undefined,
  valueOf: (name: string) => Record<string, any>,
): Record<string, any> | undefined {
  const declared = typeRootOf(type).node?.properties;
  if (!isSchemaNode(declared)) return undefined;
  const fixed = Object.keys(isSchemaNode(map.properties) ? map.properties : {});
  const patterns = Object.keys(isSchemaNode(map.patternProperties) ? map.patternProperties : {});
  const governs = (name: string) =>
    !fixed.includes(name) &&
    (pattern === undefined
      ? !patterns.some((each) => matchesPattern(each, name))
      : matchesPattern(pattern, name));
  const names = Object.keys(declared).filter(governs);
  const properties = Object.fromEntries(names.map((name) => [name, valueOf(name)]));
  if (pattern !== undefined) {
    return {
      properties,
      propertyNames: { anyOf: [{ not: { pattern } }, { enum: [...fixed, ...names] }] },
    };
  }
  return {
    properties: { ...Object.fromEntries(fixed.map((name) => [name, {}])), ...properties },
    ...(patterns.length > 0 ? { patternProperties: Object.fromEntries(patterns.map((each) => [each, {}])) } : {}),
    additionalProperties: false,
  };
}

/** A reached type as the entry `key` of the contract's `$defs`: every `#…`
 *  reference inside it names the entry rather than the contract (`#` is the
 *  entry itself). A reference to a named shape is left as written. */
function rebasedType(type: Record<string, any>, key: string): Record<string, any> {
  const entry = `#/$defs/${pointerSegment(key)}`;
  const rebase = (node: Record<string, any>): Record<string, any> => {
    const walked = withSchemaChildren(node, rebase);
    const ref = walked.$ref;
    if (typeof ref !== "string" || !(ref === "#" || ref.startsWith("#/"))) return walked;
    return { ...walked, $ref: `${entry}${ref.slice(1)}` };
  };
  const { $id: _id, ...rebased } = rebase(type);
  return rebased;
}

const annotationCarriers = new WeakMap<object, boolean>();

/** Whether a schema tree writes the annotation anywhere — remembered per
 *  contract, since one is resolved for every call site that names it. */
function carriesAnnotation(schema: Record<string, any>): boolean {
  const known = annotationCarriers.get(schema);
  if (known !== undefined) return known;
  const seen = new Set<object>();
  const carries = (node: Record<string, any>): boolean => {
    if (seen.has(node)) return false;
    seen.add(node);
    return (
      node[VALUE_SCHEMA_ANNOTATION] !== undefined ||
      schemaChildren(node).some((child) => carries(child.schema))
    );
  };
  const result = carries(schema);
  annotationCarriers.set(schema, result);
  return result;
}

/** One value level a schema node sits beneath: the node, and whether the value
 *  there is reached by a key (an object member or map value) or an index. */
interface ValueLevel {
  readonly node: Record<string, any>;
  readonly step: "key" | "index";
}

/** One annotation as a definition's schema tree writes it. */
export interface ValueSchemaAnnotation {
  /** Where it is written, from the tree's root (`properties.context`). */
  readonly path: string;
  readonly raw: unknown;
  /** The value levels from the tree's root down to the annotated node. */
  readonly levels: readonly ValueLevel[];
}

const KEY_KEYWORDS: ReadonlySet<string> = new Set(["properties", "additionalProperties", "patternProperties"]);

/** Every `x-telo-value-schema-from` a schema tree writes — exactly the nodes
 *  {@link resolveContractValueSchemas} types. */
export function valueSchemaAnnotations(schema: unknown, path = ""): ValueSchemaAnnotation[] {
  if (!isSchemaNode(schema)) return [];
  const out: ValueSchemaAnnotation[] = [];
  const seen = new Set<object>();
  const join = (base: string, key: string | number): string =>
    typeof key === "number" ? `${base}[${key}]` : appendConcreteKey(base, key);
  const walk = (node: Record<string, any>, at: string, levels: readonly ValueLevel[]): void => {
    if (seen.has(node)) return;
    seen.add(node);
    if (node[VALUE_SCHEMA_ANNOTATION] !== undefined) {
      out.push({ path: at, raw: node[VALUE_SCHEMA_ANNOTATION], levels });
    }
    for (const child of schemaChildren(node)) {
      const under = join(at, child.keyword);
      const step = KEY_KEYWORDS.has(child.keyword) ? "key" : child.keyword === "items" ? "index" : undefined;
      walk(
        child.schema,
        child.at === undefined ? under : join(under, child.at),
        step ? [...levels, { node: child.schema, step }] : levels,
      );
    }
  };
  walk(schema, path, []);
  return out;
}

/**
 * Why an annotation's `member` cannot name a property at the place it is
 * written, or undefined when it can: `#` must land on a value reached by a key,
 * and a pointer on a string.
 */
export function valueSchemaMemberProblem(
  root: Record<string, any>,
  annotation: ValueSchemaAnnotation,
  member: RelativeValueSchemaMember,
): string | undefined {
  const { levels } = annotation;
  if (member.up > levels.length) {
    return `\`member\` climbs ${member.up} level(s) out of a node only ${levels.length} level(s) deep.`;
  }
  const depth = levels.length - member.up;
  if ("key" in member) {
    return depth >= 1 && levels[depth - 1]!.step === "key"
      ? undefined
      : `\`member\` takes the key of a node that is no map value or object member, so it has no key naming a property.`;
  }
  return stringPointerProblem(depth === 0 ? root : levels[depth - 1]!.node, root, member.pointer, member.pointer.join("/"));
}

/** Why `pointer` beneath `start` names no string-typed node, or undefined;
 *  `kind` names the schema judged when it is not the annotation's own. */
function stringPointerProblem(
  start: Record<string, any>,
  root: Record<string, any>,
  pointer: readonly string[],
  written: string,
  kind?: string,
): string | undefined {
  const node = declaredNodeAt(start, root, pointer);
  if (!node) return `\`member\` names '${written}', which ${kind ?? "the schema"} does not declare there.`;
  return holdsOnlyStrings(node)
    ? undefined
    : `\`member\` names '${written}', which is not declared a string${kind ? ` in ${kind}` : ""}, so it cannot name a property.`;
}

/** The kind a reference slot names, and its author schema, inheritance
 *  resolved — read in the scope of `within`, the definition whose schema holds
 *  the slot (undefined for the kind being judged). */
export type SlotKindResolver = (
  kind: string,
  within: Record<string, any> | undefined,
) => { readonly definition: Record<string, any>; readonly schema: Record<string, any> | undefined } | undefined;

/**
 * Why an absolute `member` cannot name a property of the declaration holding
 * what `segments` reaches, or undefined when it can: the pointer must name a
 * string in the schema of the holder's kind — the kind's own `schema` when the
 * location crosses no reference slot, else each kind the last crossed slot
 * names. A kind `resolveSlotKind` does not resolve is not judged.
 */
export function absoluteMemberProblem(
  schema: Record<string, any>,
  segments: readonly string[],
  pointer: readonly string[],
  resolveSlotKind: SlotKindResolver | undefined,
): string | undefined {
  const written = `/${pointer.map(pointerSegment).join("/")}`;
  for (const holder of locationHolderSchemas(schema, segments, resolveSlotKind)) {
    if (!holder.schema) continue;
    const where = holder.definition ? `the schema of '${kindNameOf(holder.definition)}'` : "the kind's schema";
    const problem = stringPointerProblem(holder.schema, holder.schema, pointer, written, where);
    if (problem) return problem;
  }
  return undefined;
}

const kindNameOf = (definition: Record<string, any>): string => {
  const { module, name } = (definition.metadata ?? {}) as { module?: string; name?: string };
  return module ? `${module}.${name}` : String(name);
};

/**
 * The schemas of the declarations a location's values sit in: `schema` while no
 * reference slot is crossed, and past one the schema of each kind the slot
 * names, read on with the segments left. A branch the schema does not declare,
 * a node typed from elsewhere, or a kind that does not resolve yields nothing.
 */
function locationHolderSchemas(
  schema: Record<string, any>,
  segments: readonly string[],
  resolveSlotKind: SlotKindResolver | undefined,
): Array<{ schema: Record<string, any> | undefined; definition?: Record<string, any> }> {
  const out: Array<{ schema: Record<string, any> | undefined; definition?: Record<string, any> }> = [];
  const crossed = new Set<object>();
  const walk = (
    raw: unknown,
    root: Record<string, any>,
    definition: Record<string, any> | undefined,
    rest: readonly string[],
    seen: readonly object[],
  ): void => {
    const node = localTarget(raw, root);
    if (!node || seen.includes(node)) return;
    if (rest.length === 0) {
      if (!out.some((holder) => holder.schema === root)) out.push({ schema: root, ...(definition ? { definition } : {}) });
      return;
    }
    if (isRefSlot(node)) {
      if (!resolveSlotKind) return;
      for (const kind of readRefSlot(node)?.kinds ?? []) {
        const target = resolveSlotKind(kind, definition);
        if (!target?.schema || crossed.has(target.schema)) continue;
        crossed.add(target.schema);
        walk(target.schema, target.schema, target.definition, rest, []);
      }
      return;
    }
    if (node["x-telo-schema-from"] !== undefined || typeof node.$ref === "string") return;
    const here = [...seen, node];
    const [segment, ...tail] = rest;
    for (const below of schemasBelow(node, segment!)) walk(below, root, definition, tail, []);
    for (const key of ["allOf", "anyOf", "oneOf"] as const) {
      const branches = node[key];
      if (Array.isArray(branches)) for (const branch of branches) walk(branch, root, definition, rest, here);
    }
  };
  walk(schema, schema, undefined, segments, []);
  return out;
}

/** The schemas a location's `segment` reads beneath `node`: the property it
 *  names and a map's value schemas; for `*`, a list's items, or every value of a
 *  map — an object declaring value schemas, its fixed properties among them. */
function schemasBelow(node: Record<string, any>, segment: string): Record<string, any>[] {
  const properties = (node.properties ?? {}) as Record<string, unknown>;
  const mapped = [node.additionalProperties, ...Object.values((node.patternProperties ?? {}) as Record<string, unknown>)].filter(isSchemaNode);
  if (segment !== "*") return [properties[segment], ...mapped].filter(isSchemaNode);
  if (mapped.length === 0) return [node.items].filter(isSchemaNode);
  return [node.items, ...Object.values(properties), ...mapped].filter(isSchemaNode);
}

function holdsOnlyStrings(node: Record<string, any>): boolean {
  if (node.type === "string") return true;
  if (Array.isArray(node.type)) return node.type.length > 0 && node.type.every((t: unknown) => t === "string");
  if (typeof node.const === "string") return true;
  return Array.isArray(node.enum) && node.enum.length > 0 && node.enum.every((v: unknown) => typeof v === "string");
}

/**
 * Whether a kind's schema can hold a value at `segments`, the first naming a
 * field — the declaration itself is no map a `*` ranges over: every segment up to
 * the first reference slot names a declared property or a map's value schema
 * (for `*`, a list's items or a map's values), through local `$ref`s and union
 * branches. Past a reference slot the location continues in another declaration,
 * whose kind the schema does not fix; a node typed from elsewhere
 * (`x-telo-schema-from`, a non-local `$ref`) is likewise not this schema's to
 * refuse.
 */
export function schemaReachesLocation(
  schema: Record<string, any>,
  segments: readonly string[],
): boolean {
  const reaches = (raw: unknown, rest: readonly string[], seen: readonly object[]): boolean => {
    const node = localTarget(raw, schema);
    if (!node || seen.includes(node)) return false;
    if (rest.length === 0) return true;
    if (isRefSlot(node) || node["x-telo-schema-from"] !== undefined) return true;
    if (typeof node.$ref === "string") return true;
    const here = [...seen, node];
    const [segment, ...tail] = rest;
    if (schemasBelow(node, segment!).some((below) => reaches(below, tail, []))) return true;
    for (const key of ["allOf", "anyOf", "oneOf"] as const) {
      const branches = node[key];
      if (Array.isArray(branches) && branches.some((branch) => reaches(branch, rest, here))) return true;
    }
    return false;
  };
  return segments[0] !== "*" && reaches(schema, segments, []);
}

/** A node with its document-local `$ref` chain followed. */
function localTarget(node: unknown, root: Record<string, any>): Record<string, any> | undefined {
  let current = node;
  const seen = new Set<unknown>();
  while (
    current &&
    typeof current === "object" &&
    typeof (current as Record<string, any>).$ref === "string" &&
    (current as Record<string, any>).$ref.startsWith("#")
  ) {
    if (seen.has(current)) return undefined;
    seen.add(current);
    current = resolveSchemaPointer(root, (current as Record<string, any>).$ref);
  }
  return current && typeof current === "object" && !Array.isArray(current)
    ? (current as Record<string, any>)
    : undefined;
}

/** One annotated slot: its scope (`$.outputs`, `$.rows[*].value`, `$.filters.*`
 *  for every value of a map) and the annotation as written. */
export interface ValueSchemaSlot {
  readonly scope: string;
  readonly from: unknown;
  /** The map each `.*` segment of the scope is a value of, in order, and the
   *  `patternProperties` entry that reached it (none for
   *  `additionalProperties`). */
  readonly maps: ReadonlyArray<ValueSchemaMap>;
}

/** A map a slot's scope ranges over, and the value schema reaching the slot. */
export interface ValueSchemaMap {
  readonly node: Record<string, any>;
  readonly pattern?: string;
}

/** The top-level fields of a declaration a reading of `slot` starts in: the
 *  value's, each location's with its conditions', and each member's. */
export function valueSchemaSlotFields(slot: ValueSchemaSlot): { readonly value: string; readonly read: ReadonlySet<string> } | undefined {
  const [first] = scopeTokens(slot.scope) ?? [];
  if (first === undefined || typeof first === "object") return undefined;
  const read = new Set([String(first)]);
  for (const location of readValueSchemaLocations(slot.from) ?? []) {
    if ("invalid" in location) continue;
    read.add(location.segments[0]!);
    for (const condition of location.when ?? []) read.add(condition.segments[0]!);
    if (location.member && "pointer" in location.member) read.add(location.member.pointer[0]!);
  }
  return { value: String(first), read };
}

const frozenValueSchemaSlots = new WeakMap<object, readonly ValueSchemaSlot[]>();

/** Every `x-telo-value-schema-from` slot a kind's schema declares; a frozen
 *  schema's are read once. */
export function valueSchemaSlots(schema: Record<string, any>): readonly ValueSchemaSlot[] {
  if (!isFrozenSchema(schema)) return valueSchemaSlotsIn(schema, "$", []);
  let known = frozenValueSchemaSlots.get(schema);
  if (!known) frozenValueSchemaSlots.set(schema, (known = valueSchemaSlotsIn(schema, "$", [])));
  return known;
}

function valueSchemaSlotsIn(
  schema: Record<string, any>,
  path: string,
  maps: ReadonlyArray<ValueSchemaMap>,
): ValueSchemaSlot[] {
  if (!schema || typeof schema !== "object") return [];
  const out: ValueSchemaSlot[] = [];
  const from = schema[VALUE_SCHEMA_ANNOTATION];
  if ((typeof from === "string" && from.length > 0) || (from !== null && typeof from === "object")) {
    out.push({ scope: path, from, maps });
  }
  if (schema.properties) {
    for (const [key, value] of Object.entries(schema.properties as Record<string, any>)) {
      out.push(...valueSchemaSlotsIn(value, appendConcreteKey(path, key), maps));
    }
  }
  if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
    out.push(...valueSchemaSlotsIn(schema.additionalProperties, `${path}.*`, [...maps, { node: schema }]));
  }
  for (const [pattern, value] of Object.entries((schema.patternProperties ?? {}) as Record<string, unknown>)) {
    if (value && typeof value === "object") {
      out.push(...valueSchemaSlotsIn(value as Record<string, any>, `${path}.*`, [...maps, { node: schema, pattern }]));
    }
  }
  if (schema.items && typeof schema.items === "object") {
    out.push(...valueSchemaSlotsIn(schema.items, `${path}[*]`, maps));
  }
  for (const key of ["oneOf", "anyOf", "allOf"] as const) {
    if (Array.isArray(schema[key])) {
      for (const sub of schema[key]) out.push(...valueSchemaSlotsIn(sub, path, maps));
    }
  }
  return out;
}

/**
 * Where a slot's key member names its property by a MAP's key: the concrete
 * path of that map and the map it is a value of, for a value at `path` of the
 * slot — undefined where the keyed node is a property the kind's schema fixes,
 * or the member is no key.
 */
export function keyedMapAt(
  slot: ValueSchemaSlot,
  path: string,
  member: ValueSchemaMember,
): { path: string; map: ValueSchemaMap } | undefined {
  if (!("key" in member)) return undefined;
  const tokens = scopeTokens(slot.scope);
  const keys = parseConcretePath(path);
  if (!tokens || !keys || tokens.length !== keys.length) return undefined;
  const keyed = tokens.length - 1 - member.up;
  const token = tokens[keyed];
  if (keyed < 0 || typeof token !== "object" || token.wildcard !== "{}") return undefined;
  const map = slot.maps[tokens.slice(0, keyed + 1).filter((t) => typeof t === "object" && t.wildcard === "{}").length - 1];
  if (!map) return undefined;
  return { path: concretePathOf(keys.slice(0, keyed)), map };
}

/** A scope's steps as a field path's segments (`$.a[*].m.*` → `a`, `[]`, `m`,
 *  `{}`), or undefined for a scope holding a repeated group. */
function scopeTokens(scope: string): FieldPathSegment[] | undefined {
  const path = evalPathOfScope(scope) ?? scope;
  const fieldPath = evalPathAsFieldPath(path);
  return fieldPath === undefined ? undefined : parseFieldPath(fieldPath);
}

/** Whether a slot's scope names one value per resource — no `[*]` or `.*`
 *  segment. */
export function isSingleValueScope(scope: string): boolean {
  const tokens = scopeTokens(scope);
  return !!tokens && tokens.every((token) => typeof token !== "object");
}

/** Expand a `$.a[*].b` / `$.m.*` scope into the concrete values present, each
 *  with its path. */
export function resolveScopeValues(
  manifest: Record<string, any>,
  scope: string,
): Array<{ path: string; value: unknown }> {
  const tokens = scopeTokens(scope);
  if (!tokens || tokens.length === 0) return [];
  let frontier: Array<{ path: string; value: unknown }> = [{ path: "", value: manifest }];
  for (const token of tokens) {
    const next: Array<{ path: string; value: unknown }> = [];
    for (const entry of frontier) {
      const container = entry.value;
      if (!container || typeof container !== "object") continue;
      if (typeof token !== "object") {
        if (Array.isArray(container)) continue;
        const child = (container as Record<string, unknown>)[String(token)];
        if (child !== undefined) next.push({ path: appendConcreteKey(entry.path, String(token)), value: child });
      } else if (token.wildcard === "[]") {
        if (Array.isArray(container)) for (const i of heldIndices(container)) next.push({ path: `${entry.path}[${i}]`, value: container[i] });
      } else if (!Array.isArray(container)) {
        for (const [key, value] of Object.entries(container)) next.push({ path: appendConcreteKey(entry.path, key), value });
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
  return frontier;
}

/** Whether a value {@link resolveScopeValues} expands `scope` to lies at or
 *  above the place `leaf` of `manifest`, found on the way to it alone. */
export function scopeHolds(
  manifest: Record<string, any>,
  scope: string,
  leaf: readonly (string | number)[],
): boolean {
  const tokens = scopeTokens(scope);
  if (!tokens || tokens.length === 0 || tokens.length > leaf.length) return false;
  let node: unknown = manifest;
  return tokens.every((token, depth) => {
    if (!node || typeof node !== "object") return false;
    const key = leaf[depth]!;
    const isList = Array.isArray(node);
    if (typeof token !== "object" ? isList || String(token) !== String(key) : isList !== (token.wildcard === "[]")) return false;
    node = (node as Record<string | number, unknown>)[key];
    return node !== undefined;
  });
}

/** The segments of a concrete path (`a.b[2].c` → `a`, `b`, `2`, `c`), or none
 *  off the grammar. */
export function concreteSegments(path: string): string[] {
  return parseConcretePath(path)?.map(String) ?? [];
}

/** The member name a site's annotation names: the key `up` levels out, or the
 *  string at `pointer` beneath that node. Undefined when it holds no string. */
export function memberNameAt(
  manifest: Record<string, any>,
  path: string,
  member: RelativeValueSchemaMember,
): string | undefined {
  const segments = concreteSegments(path);
  if (member.up > segments.length) return undefined;
  const at = segments.slice(0, segments.length - member.up);
  if ("key" in member) {
    const key = at[at.length - 1];
    if (key === undefined) return undefined;
    let parent: unknown = manifest;
    for (const segment of at.slice(0, -1)) parent = (parent as Record<string, unknown> | undefined)?.[segment];
    return parent && typeof parent === "object" && !Array.isArray(parent) ? key : undefined;
  }
  let node: unknown = manifest;
  for (const segment of [...at, ...member.pointer]) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  return typeof node === "string" ? node : undefined;
}

/** The reserved root-level `$defs` key a member's type is carried under. */
const MEMBER_TYPE_KEY = "telo:value-schema-member";

/**
 * The schema of property `name` of `type`, carried with the type's own document
 * so a `#…` reference inside it still resolves. Undefined when the type
 * declares no such property — an undeclared key contributes nothing.
 */
export function memberTypeOf(type: Record<string, any>, name: string): Record<string, any> | undefined {
  const pointer = memberPointerOf(type, name);
  if (pointer === undefined) return undefined;
  return {
    $ref: `#/$defs/${pointerSegment(MEMBER_TYPE_KEY)}${pointer}`,
    $defs: { [MEMBER_TYPE_KEY]: rebasedType(type, MEMBER_TYPE_KEY) },
  };
}

/** The type's root with its document-local `$ref` chain followed, and where
 *  that chain lands, as a pointer into the type. */
function typeRootOf(type: Record<string, any>): { node: Record<string, any> | undefined; at: string } {
  let at = "";
  let node: Record<string, any> | undefined = type;
  const seen = new Set<unknown>();
  while (node && typeof node.$ref === "string" && node.$ref.startsWith("#") && !seen.has(node)) {
    seen.add(node);
    at = node.$ref.slice(1);
    const next = resolveSchemaPointer(type, node.$ref);
    node = next && typeof next === "object" && !Array.isArray(next) ? (next as Record<string, any>) : undefined;
  }
  return { node, at };
}

/** The pointer, within `type`, to its property `name`, or undefined. */
function memberPointerOf(type: Record<string, any>, name: string): string | undefined {
  const { node, at } = typeRootOf(type);
  const property = (node?.properties as Record<string, unknown> | undefined)?.[name];
  return property && typeof property === "object" ? `${at}/properties/${pointerSegment(name)}` : undefined;
}


const schemaFromTargetReads = new Map<string, ReferentReads>();

/** What `x-telo-schema-from` reads in the declaration its anchor names: the
 *  field at `pointer`, which the instance declares in place of its kind — a
 *  type there by its identity, a named shape whole. */
function schemaFromTarget(pointer: string): ReferentReads {
  const known = schemaFromTargetReads.get(pointer);
  if (known) return known;
  const places: ReferentPlace[] = [{ kind: "reference", keys: placeAt([], pointer), transitive: false, reads: READS_IDENTITY }];
  const reads: ReferentReads = () => places;
  schemaFromTargetReads.set(pointer, reads);
  return reads;
}

/** What `x-telo-schema-from` reads: the reference its anchor names — a
 *  sibling of the slot, or with a leading `/` a top-level field — and in the
 *  declaration it names the field its pointer names. An alias-qualified kind
 *  anchor reads nothing of the declaration. */
export const schemaFromReads: ReadReporter = ({ value, at }) => {
  if (typeof value !== "string") return [];
  const absolute = value.startsWith("/");
  const expr = absolute ? value.slice(1) : value;
  const slash = expr.indexOf("/");
  if (slash <= 0) return [];
  const anchor = expr.slice(0, slash);
  if (!absolute && anchor.includes(".")) return [];
  const keys = [...(absolute ? [] : enclosingKeys(at)), anchor];
  return [{ kind: "reference", keys, transitive: false, reads: schemaFromTarget(`/${expr.slice(slash + 1)}`) }];
};

/** What `x-telo-value-schema-from` reads: every location it names and every
 *  condition it asks under — a field of the resource or a pointer crossing its
 *  references. */
export const valueSchemaFromReads: ReadReporter = ({ value }) => {
  const out: ReadPlace[] = [];
  for (const location of readValueSchemaLocations(value) ?? []) {
    if ("invalid" in location) continue;
    for (const segments of [location.segments, ...(location.when ?? []).map((condition) => condition.segments)]) {
      const pointer = `/${segments.map(pointerSegment).join("/")}`;
      out.push({ kind: "reference", keys: fieldPlace([], pointer)!.slice(0, 1), transitive: true, reads: pointerReads([pointer]) });
    }
  }
  return out;
};
