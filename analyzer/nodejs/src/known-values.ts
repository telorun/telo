/**
 * `x-telo-known-values: { keysOf: <JSON Pointer>, description?: <JSON Pointer> }`
 * — the annotation's single reader.
 *
 * ```yaml
 * properties:
 *   catalog: { x-telo-ref: { kind: Acme.Catalog, use: dependency } }
 *   choice: { type: string, x-telo-known-values: { keysOf: /catalog/names, description: /description } }
 * ```
 *
 * On a schema node: a literal string written there must be one of the member
 * names of the map at `keysOf`, an RFC 6901 pointer from the root of the
 * declaration holding the annotation — the resource for a kind's `schema:`
 * node, the callee for a node of its input contract — crossing each reference
 * on the way (an inline declaration, extracted, or a `!ref`) into the
 * declaration it names. `description`, rooted at each member's value, names
 * the member's description. A computed value is never refused, and a map the
 * pointer cannot reach — a computed one, an unresolved reference, a value on
 * the way that is no map, an absent map whose schema declares no `default:` —
 * checks nothing. An absent map is read as its schema `default:` fills it.
 *
 * A union in the value's schema is entered through the branches whose `type`
 * admits the value; where several do and their annotated sites differ, nothing
 * beneath the union is checked.
 *
 * Read by the analyzer alone: `VALUE_UNKNOWN` at a resource's own field and at
 * a call's argument, and {@link knownValuesAt}'s answer, which editors read.
 * The strict half refuses a malformed or misplaced annotation as
 * `SCHEMA_VIOLATION` where it is written.
 *
 * It names no kind. Browser-safe: no Node built-ins.
 */
import { isCompiledValue, schemaPattern } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import type { DefinitionLookup } from "./definition-registry.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { crossingPlace, pointerReads, type ReadPlace } from "./read-place.js";
import { readRefSlot } from "./ref-slot.js";
import { isResolvedReference } from "./resolved-reference.js";
import { resolveRefIn, type ExternalSchemaResolver } from "./schema-compat.js";
import { finishedFill, schemaDefaults } from "./schema-defaults.js";
import { resolveReference, scopeReadAt, type ReferenceName } from "./scoped-name-resolver.js";
import { pointerSegments } from "./text-slot.js";
import { renderValuePath, type ValuePath } from "./value-schema-walk.js";

export const KNOWN_VALUES_ANNOTATION = "x-telo-known-values";

export const VALUE_UNKNOWN = "VALUE_UNKNOWN";

type Schema = Record<string, any>;
type Key = string | number;

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** A value no reader looks into: an expression or an embed. */
const isComputed = (value: unknown): boolean => isTaggedSentinel(value) || isCompiledValue(value);

/** The annotation, read. */
export interface KnownValuesAnnotation {
  /** Where the map is, from the root of the declaration holding the annotation. */
  readonly keysOf: readonly string[];
  /** `keysOf` as written. */
  readonly pointer: string;
  /** Where each member's description is, from the member's value. */
  readonly description?: readonly string[];
}

/** One known value and its description, as written: a string or a `Text`. */
export interface KnownValue {
  readonly value: string;
  readonly description?: unknown;
}

const ANNOTATION_KEYS: readonly string[] = ["keysOf", "description"];

/** A non-empty RFC 6901 pointer's segments, or undefined. */
function pointer(raw: unknown): string[] | undefined {
  return typeof raw === "string" && raw !== "" ? pointerSegments(raw) : undefined;
}

/** The annotation as written on a node, or undefined when it is malformed. */
export function readKnownValues(raw: unknown): KnownValuesAnnotation | undefined {
  if (!isPlainObject(raw) || Object.keys(raw).some((key) => !ANNOTATION_KEYS.includes(key))) return undefined;
  const keysOf = pointer(raw.keysOf);
  if (!keysOf) return undefined;
  const written = raw.keysOf as string;
  if (raw.description === undefined) return { keysOf, pointer: written };
  const description = pointer(raw.description);
  return description ? { keysOf, pointer: written, description } : undefined;
}

// ---------------------------------------------------------------------------
// What the map holds
// ---------------------------------------------------------------------------

/** What the reader asks of the analysis it runs in. */
export interface KnownValuesHost {
  /** The declaration a reference held at `keys` of `holder` names, resolved
   *  where `holder` writes it. */
  declarationOf(reference: unknown, holder: Record<string, any>, keys: readonly Key[]): Record<string, any> | undefined;
  /** The effective schema of the kind `declaration` declares, read in its module. */
  schemaOf(declaration: Record<string, any>): Schema | undefined;
  /** Resolves a named shape. */
  readonly external?: ExternalSchemaResolver;
}

/** A host over an analysis's declarations and registry: a reference resolved
 *  by the scoped name rule in the module of the declaration holding it, a kind
 *  through that module's aliases. */
export function knownValuesHost(
  types: DeclarationRequests,
  defs: DefinitionLookup,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  external?: ExternalSchemaResolver,
): KnownValuesHost {
  const scopeOf = (declaration: Record<string, any>) =>
    moduleAliasScope({ module: declaration.metadata?.module }, aliases, aliasesByModule);
  return {
    declarationOf(reference, holder, keys) {
      if (!isResolvedReference(reference)) return undefined;
      const module = holder.metadata?.module as string | undefined;
      const scope = scopeOf(holder);
      const found = resolveReference(
        types.names,
        reference as ReferenceName,
        module,
        (alias) => scope.moduleForAlias(alias),
        scopeReadAt(holder, renderValuePath(keys as ValuePath)),
      ) as Record<string, any> | undefined;
      return found && found.kind !== "Telo.Import" ? found : undefined;
    },
    schemaOf(declaration) {
      const kind = declaration.kind;
      if (typeof kind !== "string") return undefined;
      const definition = defs.resolve(kind) ?? defs.resolve(scopeOf(declaration).resolveKind(kind) ?? kind);
      return defs.effectiveSchemaOf(definition) as Schema | undefined;
    },
    external: external ?? ((ref) => defs.schemaForId(ref)),
  };
}

/** `declaration` with every schema `default:` its kind declares filled. */
function filled(declaration: Record<string, any>, host: KnownValuesHost): Record<string, any> {
  const schema = host.schemaOf(declaration);
  if (!schema) return declaration;
  const defaults = schemaDefaults(schema, { external: host.external });
  return finishedFill(() => defaults.fill(declaration), declaration) as Record<string, any>;
}

/**
 * The names the map `annotation.keysOf` reaches from `declaration` declares,
 * each with its description, in the map's order — an array-index name (a
 * canonical decimal below 2^32 − 1) first, ascending, then the rest as written
 * — or undefined when the pointer reaches no map a manifest wrote.
 */
export function knownValuesIn(
  declaration: Record<string, any>,
  annotation: KnownValuesAnnotation,
  host: KnownValuesHost,
): KnownValue[] | undefined {
  let holder = declaration;
  let value: unknown = filled(declaration, host);
  let keys: Key[] = [];
  for (const segment of annotation.keysOf) {
    if (isResolvedReference(value)) {
      const target = host.declarationOf(value, holder, keys);
      if (!target) return undefined;
      holder = target;
      value = filled(target, host);
      keys = [];
    }
    if (!isPlainObject(value) || isComputed(value)) return undefined;
    value = value[segment];
    keys.push(segment);
  }
  if (!isPlainObject(value) || isComputed(value) || isResolvedReference(value)) return undefined;
  return Object.entries(value).map(([name, member]) => {
    const description = annotation.description ? descriptionAt(member, annotation.description) : undefined;
    return description === undefined ? { value: name } : { value: name, description };
  });
}

/** The literal description at `segments` of a member's value: a string or a
 *  `Text` written as a map; a computed one is none. */
function descriptionAt(member: unknown, segments: readonly string[]): unknown {
  let value = member;
  for (const segment of segments) {
    if (!isPlainObject(value) || isComputed(value)) return undefined;
    value = value[segment];
  }
  if (typeof value === "string") return value;
  return isPlainObject(value) && !isComputed(value) && !isResolvedReference(value) ? value : undefined;
}

// ---------------------------------------------------------------------------
// Where a value is checked
// ---------------------------------------------------------------------------

/** One literal written at an annotated node. */
export interface KnownValueSite {
  readonly path: ValuePath;
  readonly text: string;
  readonly annotation: KnownValuesAnnotation;
}

/** Whether a union branch's `type`, past its own `$ref`, admits `value`; a
 *  branch declaring no `type` admits every value. */
function admits(node: Schema, root: Schema, value: unknown, external: ExternalSchemaResolver | undefined): boolean {
  const { schema } = resolveRefIn(node, root, external);
  const types = typeof schema.type === "string" ? [schema.type] : Array.isArray(schema.type) ? schema.type : undefined;
  if (!types) return true;
  const actual =
    value === null
      ? "null"
      : Array.isArray(value)
        ? "array"
        : typeof value === "number"
          ? Number.isInteger(value)
            ? "integer"
            : "number"
          : typeof value === "object"
            ? "object"
            : typeof value;
  return types.some((type: unknown) => type === actual || (type === "number" && actual === "integer"));
}

const siteKey = (site: KnownValueSite) => `${renderValuePath(site.path)}\u0000${JSON.stringify(site.annotation)}`;

/**
 * Every literal string `data` holds at a node annotated `x-telo-known-values`,
 * found by walking `schema` and the value in tandem: `properties`,
 * `patternProperties`, `additionalProperties`, `items`, `$ref` (local and
 * named), `allOf`, and the union rule above. `path` is where `data` stands.
 */
export function knownValueSites(
  schema: Schema,
  data: unknown,
  external: ExternalSchemaResolver | undefined,
  path: ValuePath = [],
): KnownValueSite[] {
  if (!declaresKnownValues(schema, external)) return [];
  // The nodes being walked at each place: a schema recursing in place ends.
  const open = new Map<object, Set<string>>();
  const walk = (node: unknown, root: Schema, value: unknown, at: ValuePath): KnownValueSite[] => {
    if (!isSchema(node) || value === undefined || isComputed(value) || isResolvedReference(value)) return [];
    const key = renderValuePath(at);
    const places = open.get(node) ?? new Set<string>();
    if (places.has(key)) return [];
    places.add(key);
    open.set(node, places);
    try {
      const out: KnownValueSite[] = [];
      const annotation = readKnownValues(node[KNOWN_VALUES_ANNOTATION]);
      if (annotation && typeof value === "string") out.push({ path: at, text: value, annotation });
      if (typeof node.$ref === "string") {
        const target = resolveRefIn(node, root, external);
        if (target.schema !== node) out.push(...walk(target.schema, target.root, value, at));
      }
      if (Array.isArray(node.allOf)) for (const part of node.allOf) out.push(...walk(part, root, value, at));
      for (const union of ["anyOf", "oneOf"] as const) {
        if (!Array.isArray(node[union])) continue;
        const found = node[union]
          .filter((branch: unknown) => isSchema(branch) && admits(branch, root, value, external))
          .map((branch: Schema) => walk(branch, root, value, at));
        const signatures = new Set(found.map((sites: KnownValueSite[]) => sites.map(siteKey).sort().join("\u0001")));
        if (found.length > 0 && signatures.size === 1) out.push(...found[0]!);
      }
      if (Array.isArray(value)) {
        value.forEach((item, index) => {
          out.push(...walk(Array.isArray(node.items) ? node.items[index] : node.items, root, item, [...at, index]));
        });
      } else if (isPlainObject(value)) {
        const properties = isSchema(node.properties) ? node.properties : {};
        for (const [name, child] of Object.entries(value)) {
          if (Object.hasOwn(properties, name)) {
            out.push(...walk(properties[name], root, child, [...at, name]));
            continue;
          }
          const patterns = Object.entries(isSchema(node.patternProperties) ? node.patternProperties : {}).filter(([source]) =>
            schemaPattern(source, "u").test(name),
          );
          for (const [, pattern] of patterns) out.push(...walk(pattern, root, child, [...at, name]));
          if (patterns.length === 0 && isSchema(node.additionalProperties)) {
            out.push(...walk(node.additionalProperties, root, child, [...at, name]));
          }
        }
      }
      return out;
    } finally {
      places.delete(key);
    }
  };
  const unique = new Map<string, KnownValueSite>();
  for (const site of walk(schema, schema, data, path)) unique.set(siteKey(site), site);
  return [...unique.values()];
}

const declaring = new WeakMap<object, boolean>();

/**
 * True when `schema` writes the annotation anywhere it reaches — asked before a
 * value is walked, since almost no schema does. A node reaching no named shape
 * is memoized; a named shape is resolved each time and memoized as a node.
 */
function declaresKnownValues(schema: Schema, external: ExternalSchemaResolver | undefined): boolean {
  const open = new Set<object>();
  const scan = (node: unknown): { found: boolean; named: boolean } => {
    if (!node || typeof node !== "object") return { found: false, named: false };
    const known = declaring.get(node);
    if (known !== undefined) return { found: known, named: false };
    if (open.has(node)) return { found: false, named: false };
    open.add(node);
    let found = false;
    let named = false;
    if (!Array.isArray(node)) {
      const record = node as Schema;
      if (KNOWN_VALUES_ANNOTATION in record) found = true;
      if (typeof record.$ref === "string" && !record.$ref.startsWith("#")) {
        named = true;
        const target = resolveRefIn(record, record, external).schema;
        if (target !== record && scan(target).found) found = true;
      }
    }
    for (const child of Object.values(node)) {
      const inner = scan(child);
      found ||= inner.found;
      named ||= inner.named;
    }
    open.delete(node);
    if (found || !named) declaring.set(node, found);
    return { found, named };
  };
  return scan(schema).found;
}

/** A literal naming no known value. */
export interface KnownValueProblem {
  /** The literal's place, from the root `data` stands at. */
  readonly path: ValuePath;
  readonly message: string;
}

/** The sentence `VALUE_UNKNOWN` carries. */
export function valueUnknownMessage(text: string, known: readonly KnownValue[]): string {
  return known.length === 0
    ? `${JSON.stringify(text)} is not a known value: the map it is checked against declares no names.`
    : `${JSON.stringify(text)} is not one of ${known.map((each) => each.value).join(", ")}.`;
}

/**
 * Each literal `data` holds at an annotated node of `schema` that names no
 * member of its map, the map read from `holder` — the declaration itself for
 * its own fields, the callee for a call's arguments.
 */
export function knownValueProblems(
  schema: Schema,
  data: unknown,
  holder: Record<string, any>,
  host: KnownValuesHost,
  path: ValuePath = [],
): KnownValueProblem[] {
  const out: KnownValueProblem[] = [];
  for (const site of knownValueSites(schema, data, host.external, path)) {
    const known = knownValuesIn(holder, site.annotation, host);
    if (!known || known.some((each) => each.value === site.text)) continue;
    out.push({ path: site.path, message: valueUnknownMessage(site.text, known) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// What an editor offers
// ---------------------------------------------------------------------------

/** A call's argument map, as {@link knownValuesAt} reads it. */
export interface KnownValuesCall {
  /** Where the map is, as the call site renders it (`steps[0].inputs`). */
  readonly path: string;
  readonly values: unknown;
  /** The callee its contract's pointers are read from. */
  readonly callee: Record<string, any> | undefined;
  /** The callee's input contract. */
  readonly contract: Schema | undefined;
}

/** The annotation the schema node at `path` of `data` declares, by the union
 *  rule the check uses; a value absent at the end admits every branch. */
function annotationAt(
  schema: Schema,
  data: unknown,
  path: ValuePath,
  external: ExternalSchemaResolver | undefined,
): KnownValuesAnnotation | undefined {
  // Each node reached, with the document its local references resolve against.
  const expand = (node: unknown, root: Schema, value: unknown): Array<{ node: Schema; root: Schema }> => {
    const out: Array<{ node: Schema; root: Schema }> = [];
    const seen = new Set<object>();
    const visit = (n: unknown, r: Schema) => {
      if (!isSchema(n) || seen.has(n)) return;
      seen.add(n);
      out.push({ node: n, root: r });
      if (typeof n.$ref === "string") {
        const target = resolveRefIn(n, r, external);
        if (target.schema !== n) visit(target.schema, target.root);
      }
      if (Array.isArray(n.allOf)) for (const part of n.allOf) visit(part, r);
      for (const union of ["anyOf", "oneOf"] as const) {
        if (!Array.isArray(n[union])) continue;
        for (const branch of n[union]) {
          if (isSchema(branch) && (value === undefined || admits(branch, r, value, external))) visit(branch, r);
        }
      }
    };
    visit(node, root);
    return out;
  };
  let current = expand(schema, schema, data);
  let value = data;
  for (const segment of path) {
    const child = isPlainObject(value) || Array.isArray(value) ? (value as Record<string | number, unknown>)[segment] : undefined;
    const next: Array<{ node: Schema; root: Schema }> = [];
    for (const { node, root } of current) {
      const members =
        typeof segment === "number"
          ? [Array.isArray(node.items) ? node.items[segment] : node.items]
          : memberOf(node, segment);
      for (const member of members) next.push(...expand(member, root, child));
    }
    current = next;
    value = child;
  }
  const found = new Map<string, KnownValuesAnnotation>();
  for (const { node } of current) {
    const annotation = readKnownValues(node[KNOWN_VALUES_ANNOTATION]);
    if (annotation) found.set(JSON.stringify(annotation), annotation);
  }
  return found.size === 1 ? [...found.values()][0] : undefined;
}

/**
 * The known values at `path` of `declaration`, each with its description, in
 * the map's order: the annotation of the declaration's own field there, read
 * against `schema` (its kind's effective schema), else of a call's argument at
 * that place, read against the callee's contract. Empty where none is known.
 */
export function knownValuesAt(
  declaration: Record<string, any>,
  schema: Schema | undefined,
  path: ValuePath,
  host: KnownValuesHost,
  calls: readonly KnownValuesCall[],
): KnownValue[] {
  const own = schema ? annotationAt(schema, declaration, path, host.external) : undefined;
  if (own) return knownValuesIn(declaration, own, host) ?? [];
  for (let k = path.length; k >= 0; k--) {
    const at = renderValuePath(path.slice(0, k));
    for (const call of calls) {
      if (call.path !== at || !call.callee || !call.contract) continue;
      const annotation = annotationAt(call.contract, call.values, path.slice(k), host.external);
      if (annotation) return knownValuesIn(call.callee, annotation, host) ?? [];
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// What a check reads
// ---------------------------------------------------------------------------

/** What a check of `annotation` reads in the declaration holding it: the
 *  pointer's first member, and each reference it crosses on to the rest. */
export function knownValuesPlaces(annotation: KnownValuesAnnotation): ReadPlace[] {
  return [
    { kind: "reference", keys: crossingPlace(annotation.pointer), transitive: true, reads: pointerReads([annotation.pointer]) },
  ];
}

/** What the annotation reads, wherever it is written: the map its pointer names. */
export const knownValuesReads = ({ value }: { readonly value: unknown }): readonly ReadPlace[] => {
  const annotation = readKnownValues(value);
  return annotation ? knownValuesPlaces(annotation) : [];
};

/** Every annotation `schema` writes, through the keywords a schema nests
 *  schemas under and the named shapes it references. */
export function knownValuesAnnotationsIn(schema: unknown, external?: ExternalSchemaResolver): KnownValuesAnnotation[] {
  const out: KnownValuesAnnotation[] = [];
  const seen = new Set<object>();
  const visit = (node: unknown, root: Schema): void => {
    if (!isSchema(node) || seen.has(node)) return;
    seen.add(node);
    const annotation = readKnownValues(node[KNOWN_VALUES_ANNOTATION]);
    if (annotation) out.push(annotation);
    if (typeof node.$ref === "string") {
      const target = resolveRefIn(node, root, external);
      if (target.schema !== node) visit(target.schema, target.root);
    }
    forEachSubschema(node, (child) => visit(child, root));
  };
  if (isSchema(schema)) visit(schema, schema);
  return out;
}

/** Each subschema `node` nests, with the keys it sits under. */
export function forEachSubschema(node: Schema, visit: (child: unknown, keys: readonly Key[]) => void): void {
  for (const map of ["properties", "patternProperties", "$defs", "definitions"] as const) {
    if (!isSchema(node[map])) continue;
    for (const [key, child] of Object.entries(node[map] as Schema)) visit(child, [map, key]);
  }
  for (const key of ["additionalProperties", "not", "if", "then", "else", "contains"]) {
    if (node[key] !== undefined) visit(node[key], [key]);
  }
  if (Array.isArray(node.items)) node.items.forEach((item, i) => visit(item, ["items", i]));
  else if (node.items !== undefined) visit(node.items, ["items"]);
  for (const key of ["oneOf", "anyOf", "allOf"] as const) {
    if (Array.isArray(node[key])) node[key].forEach((branch: unknown, i: number) => visit(branch, [key, i]));
  }
}

// ---------------------------------------------------------------------------
// The strict half
// ---------------------------------------------------------------------------

/** How a pointer of an annotation is followed through a kind's schema. */
export interface KindPointerReach {
  /** The schema the pointer is read from: the kind's effective schema. */
  readonly root: Schema;
  /** The effective schemas of each kind a reference slot names and every kind
   *  assignable to it, or undefined when one of them does not resolve. */
  slotSchemas(kinds: readonly string[]): readonly Schema[] | undefined;
}

/** The schema nodes a property schema is, through references and unions, each
 *  with the document its local references resolve against. */
function alternativesOf(node: unknown, root: Schema, external: ExternalSchemaResolver | undefined): Array<{ node: Schema; root: Schema }> {
  const out: Array<{ node: Schema; root: Schema }> = [];
  const seen = new Set<object>();
  const visit = (n: unknown, r: Schema) => {
    if (!isSchema(n) || seen.has(n)) return;
    seen.add(n);
    out.push({ node: n, root: r });
    if (typeof n.$ref === "string") {
      const target = resolveRefIn(n, r, external);
      if (target.schema !== n) visit(target.schema, target.root);
    }
    for (const union of ["oneOf", "anyOf", "allOf"] as const) {
      if (Array.isArray(n[union])) for (const branch of n[union]) visit(branch, r);
    }
  };
  visit(node, root);
  return out;
}

const holdsNoObject = (node: Schema) =>
  typeof node.type === "string" ? node.type !== "object" : Array.isArray(node.type) && !node.type.includes("object");

/** The members `segment` names in the object schema `alternative`. */
function memberOf(alternative: Schema, segment: string): unknown[] {
  if (isSchema(alternative.properties) && Object.hasOwn(alternative.properties, segment)) {
    return [alternative.properties[segment]];
  }
  const patterns = Object.entries(isSchema(alternative.patternProperties) ? alternative.patternProperties : {})
    .filter(([source]) => schemaPattern(source, "u").test(segment))
    .map(([, child]) => child);
  if (patterns.length > 0) return patterns;
  return isSchema(alternative.additionalProperties) ? [alternative.additionalProperties] : [];
}

/**
 * What the pointer `segments` names in the kind's schema: every node of the
 * property it ends at, none where nothing declares one. `crosses` says whether
 * it goes on through a reference slot into what the kinds the slot names
 * declare; undefined where one of those kinds does not resolve.
 */
export function pointerTargets(
  segments: readonly string[],
  reach: KindPointerReach,
  external: ExternalSchemaResolver | undefined,
  crosses: boolean,
): Schema[] | undefined {
  let current: Array<{ node: Schema; root: Schema }> = [{ node: reach.root, root: reach.root }];
  for (const segment of segments) {
    const next: Array<{ node: Schema; root: Schema }> = [];
    for (const holder of current) {
      for (const alternative of alternativesOf(holder.node, holder.root, external)) {
        const slot = readRefSlot(alternative.node);
        if (slot) {
          if (!crosses) continue;
          const schemas = reach.slotSchemas(slot.kinds);
          if (!schemas) return undefined;
          for (const schema of schemas) {
            for (const child of alternativesOf(schema, schema, external)) {
              for (const member of memberOf(child.node, segment)) next.push({ node: member as Schema, root: child.root });
            }
          }
          continue;
        }
        for (const member of memberOf(alternative.node, segment)) next.push({ node: member as Schema, root: alternative.root });
      }
    }
    current = next.filter((each) => isSchema(each.node));
  }
  return current.flatMap((target) => alternativesOf(target.node, target.root, external).map(({ node }) => node));
}

/**
 * Why the annotation on `node` is malformed or misplaced, or undefined when it
 * is not. `reach`, given for a kind's schema or a contract the kind declares,
 * also holds `keysOf` to the kind: it must name a property declared on its
 * path — crossing a reference slot into what any kind the slot names, or one
 * assignable to it, declares — that may hold a map and is no reference slot.
 */
export function knownValuesAnnotationProblem(
  node: Schema,
  where: string,
  external: ExternalSchemaResolver | undefined,
  reach?: KindPointerReach,
): string | undefined {
  const raw = node[KNOWN_VALUES_ANNOTATION];
  const shape = `The annotation is { keysOf: <JSON Pointer from the declaration's root to the map>, description?: <JSON Pointer from each member's value> }.`;
  if (!isPlainObject(raw)) return `'${where}' must be an object. ${shape}`;
  const other = Object.keys(raw).find((key) => !ANNOTATION_KEYS.includes(key));
  if (other !== undefined) return `'${where}' declares '${other}', which it does not take. ${shape}`;
  if (!pointer(raw.keysOf)) return `'${where}' has a 'keysOf' that is no JSON Pointer naming a member ('/names'). ${shape}`;
  if (raw.description !== undefined && !pointer(raw.description)) {
    return `'${where}' has a 'description' that is no JSON Pointer naming a member ('/description'). ${shape}`;
  }
  if (!reach) return undefined;
  const written = raw.keysOf as string;
  const targets = pointerTargets(pointer(raw.keysOf)!, reach, external, true);
  if (!targets) return undefined;
  if (targets.length === 0) {
    return `'${where}: { keysOf: ${written} }' names no property the declaration declares; point it at the map whose member names are the known values.`;
  }
  if (targets.some((target) => readRefSlot(target) !== undefined)) {
    return `'${where}: { keysOf: ${written} }' names a reference slot, not a map; point it at the map inside the declaration it references ('${written}/<field>').`;
  }
  if (targets.every(holdsNoObject)) {
    return `'${where}: { keysOf: ${written} }' names a property that holds no map; point it at the map whose member names are the known values.`;
  }
  return undefined;
}

/** A misuse of the annotation in a schema document. */
export interface KnownValuesAnnotationProblem {
  /** Where the annotation is written, from the document root. */
  readonly path: string;
  readonly message: string;
}

/** Every misuse of the annotation in `schema`, written at `at` of its document
 *  — a contract a kind declares, held to the kind through `reach`. */
export function knownValuesAnnotationProblems(
  schema: unknown,
  at: ValuePath,
  external: ExternalSchemaResolver | undefined,
  reach?: KindPointerReach,
): KnownValuesAnnotationProblem[] {
  const out: KnownValuesAnnotationProblem[] = [];
  const seen = new Set<object>();
  const visit = (node: unknown, path: ValuePath): void => {
    if (!isSchema(node) || seen.has(node)) return;
    seen.add(node);
    if (KNOWN_VALUES_ANNOTATION in node) {
      const where = renderValuePath([...path, KNOWN_VALUES_ANNOTATION]);
      const message = knownValuesAnnotationProblem(node, where, external, reach);
      if (message) out.push({ path: where, message });
    }
    forEachSubschema(node, (child, keys) => visit(child, [...path, ...keys]));
  };
  visit(schema, at);
  return out;
}
