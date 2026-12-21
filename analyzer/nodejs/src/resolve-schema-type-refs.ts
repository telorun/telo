import type { ResourceDefinition } from "@telorun/sdk";
import { inheritSchemaPlace, inheritSchemaPlaces } from "./schema-provenance.js";
import { carryAuthoredSchemaRef, carryMintedSchemaRef, holdsMintedSchemaRef, markMintedSchemaRef, recordAuthoredSchemaRef } from "./authored-schema-refs.js";
import { writtenModuleIdentity, type WrittenModuleAnswer } from "./written-schema-id.js";
import { kindRole } from "./extends-resolution.js";
import type { ResourceManifest } from "@telorun/sdk";
import { canonicalTypeSchemaId, parseCanonicalTypeSchemaId, parseTeloTypeRef } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { isTaggedSentinel } from "@telorun/templating";
import { definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { schemaReferenceParts } from "./schema-reference.js";
import { isResolvedReference, referenceBindingOf, RESOLVED_REFERENCE_MARKER } from "./resolved-reference.js";
import { withCanonicalAnnotationKinds } from "./resolve-schema-ref-kinds.js";
import { isModuleKind } from "./module-kinds.js";

/** Schema-bearing fields on a Telo.Definition / Telo.Type resource. */
const SCHEMA_FIELDS = ["schema", "inputType", "outputType"];

/** A callable's signature. Walked separately because neither is itself a
 *  reference SLOT — the shapes sit one level in, at `params[].schema` and
 *  `returns.schema` — so a reference there is rewritten outright rather than
 *  kept with the canonical id stamped beside it. */
const SIGNATURE_FIELDS = ["params", "returns"];

/**
 * Rewrites schema references to their canonical, module-scoped form, in place.
 *
 * A named shape is written with the reference tag — `!ref File` for the declaring
 * module's own, `!ref <Alias>.<File>` for one an imported library exports — which
 * is Telo's ONE reference grammar, and `use: schema` has been in the `x-telo-ref`
 * vocabulary for exactly this relation all along (*names a shape; no runtime
 * instance, no edge*). Phase 2.5 has already turned the tag into `{kind, name,
 * alias?}`; this pass turns that into `{ $ref: "telo:<module>/<type>" }`, the id
 * the type registered its schema under.
 *
 * WHY NORMALIZE RATHER THAN RESOLVE. Substituting the shape itself would inline
 * it, which changes schema identity — the compiled-validator cache is keyed on it
 * — and would make a self-recursive shape inexpressible. Keeping a REFERENCE is
 * what every validator wants, and it is not an AJV concern: a Rust validator
 * wants a registered id just as much. So the tag is the authoring surface and the
 * canonical `$ref` is the internal form, exactly as `resolveRefSentinels`
 * already splits authoring sugar from canonical form.
 *
 * ALIAS SCOPE IS WHAT THE CANONICAL FORM CARRIES. The authority is resolved in
 * the DECLARING module's scope, so the id names the owning module and two
 * libraries declaring a shape of the same name stay distinct. A downstream
 * resolver reads the module off the id instead of matching a bare name, which is
 * how an alias used to get silently dropped.
 *
 * The legacy authoring spelling `$ref: "telo://<authority>/<type>"` is resolved
 * the same way, since a published artifact carries it. The version lives on the
 * `imports:` entry, never the URI — only the pinned version is loaded, so the
 * canonical id is version-free; a JSON Pointer into a shape
 * (`telo://Self/<type>#/properties/x`) keeps its pointer. A canonical id as
 * written (`telo:<Name>/<type>`) names a module by name: it becomes the id of
 * the module the written-id rule answers (`written-schema-id.ts`), and one it
 * answers nothing or two modules for stays as written. An id this pass minted
 * is never read again, and fragment-bearing built-ins
 * (`telo://manifest#/$defs/ResourceRef`) do not match the `authority/type`
 * grammar.
 */
export function resolveSchemaTypeRefs(
  resources: ResourceManifest[],
  aliases?: AliasResolver,
  aliasesByModule?: Map<string, AliasResolver>,
  /** The definitions a reference's kind resolves to. With them every other field's
   *  references to a named shape get the canonical id stamped beside them too. */
  defs?: ShapeKindSource,
): void {
  for (const r of resources) {
    const ownModule = (r.metadata as { module?: string } | undefined)?.module;
    const resolver = moduleAliasScope(r.metadata, aliases, aliasesByModule);
    const resolveAuthority = (authority: string, typeName: string): string | undefined =>
      authority === "Self" ? ownModule : resolver?.declaringModule(authority, typeName);
    const written = writtenIdResolver(resolver);
    for (const field of SCHEMA_FIELDS) {
      canonicalizeInPlace((r as Record<string, unknown>)[field], resolveAuthority, written, ownModule, true);
    }
    for (const field of SIGNATURE_FIELDS) {
      canonicalizeInPlace((r as Record<string, unknown>)[field], resolveAuthority, written, ownModule, false);
    }
    // A module document's `variables:` / `secrets:` entries are schemas, read
    // in the module the document declares.
    if (isModuleKind(r.kind)) {
      const declared = ownModule ?? (r.metadata as { name?: string } | undefined)?.name;
      const authority = (alias: string, typeName: string) =>
        alias === "Self" ? declared : resolver?.declaringModule(alias, typeName);
      for (const field of ["variables", "secrets"]) {
        const block = (r as Record<string, unknown>)[field];
        if (!block || typeof block !== "object" || Array.isArray(block)) continue;
        for (const entry of Object.values(block)) canonicalizeInPlace(entry, authority, written, declared, false);
      }
    }
    if (!defs) continue;
    const namesShape = (kind: string): boolean =>
      kindRole(definitionInScope(defs, kind, r.metadata, aliases, aliasesByModule), (k) => defs.resolve(k)) === "Telo.Type";
    for (const [field, value] of Object.entries(r)) {
      if (field === "kind" || field === "metadata" || SCHEMA_FIELDS.includes(field) || SIGNATURE_FIELDS.includes(field)) {
        continue;
      }
      stampShapeReferences(value, resolveAuthority, ownModule, namesShape);
    }
  }
}

/**
 * The copy of `definition` the registry holds, derived in the scope of the
 * module that DECLARED it, read off the writer's alias scope alone — never by
 * looking a name up, so the copy is the same in every configuration:
 *
 *  - every kind an annotation names (`x-telo-ref` and its `callsCoReferrers`,
 *    `x-telo-requires-zone`, a referrer rule's `referrer:`, a resource rule's
 *    `reachable.kind`, `x-telo-text-keys`) as the canonical `<module>.<Kind>`
 *    (`withCanonicalAnnotationKinds`);
 *  - every named-shape reference in its schema, contract and signature as the
 *    canonical id — a `telo://<Self|Alias>/<Type>` `$ref` rewritten to
 *    `telo:<module>/<Type>`, a written `telo:<Name>/<Type>` to the id of the
 *    module the written-id rule answers, and a `!ref` in its contract or
 *    signature replaced by `{ $ref: "telo:<module>/<Type>" }`;
 *  - `extends` as `canonicalExtends` when one is given.
 *
 * A kind extending it in merge form inherits these nodes, and its own module is
 * the scope its effective schema is read in, so a name left for later would
 * name a kind or shape of the CHILD's module. The document the author wrote is
 * never written to: only the containers on the way to a rewritten node are
 * copied, and with nothing to rewrite the definition itself is returned. A name
 * the scope cannot answer is left as written, for the check that reports it.
 */
export function registeredDefinitionCopy<T extends object>(
  definition: T,
  aliases?: AliasResolver,
  aliasesByModule?: Map<string, AliasResolver>,
  canonicalExtends?: string,
): T {
  return registeredDefinitionForms(definition, aliases, aliasesByModule, canonicalExtends).registered;
}

/**
 * {@link registeredDefinitionCopy} with the step it is built from: `kinds` is
 * the definition with its annotation kinds canonical and every other node as
 * written — what a reader judging a kind document's annotations compares — and
 * `registered` adds the named-shape ids and `extends`.
 */
export function registeredDefinitionForms<T extends object>(
  definition: T,
  aliases?: AliasResolver,
  aliasesByModule?: Map<string, AliasResolver>,
  canonicalExtends?: string,
): { kinds: T; registered: T } {
  const metadata = (definition as { metadata?: { module?: string } }).metadata;
  const ownModule = metadata?.module;
  const resolver = moduleAliasScope(metadata, aliases, aliasesByModule);
  const resolveAuthority = (authority: string, typeName: string): string | undefined =>
    authority === "Self" ? ownModule : resolver?.declaringModule(authority, typeName);
  const written = writtenIdResolver(resolver);
  const kinds = resolver ? withCanonicalAnnotationKinds(definition, resolver) : definition;
  let copy: Record<string, unknown> | undefined = kinds === definition ? undefined : { ...(kinds as Record<string, unknown>) };
  for (const field of [...SCHEMA_FIELDS, ...SIGNATURE_FIELDS]) {
    const value = (kinds as Record<string, unknown>)[field];
    const canonical = canonicalTypeRefStrings(value, resolveAuthority, written, field !== "schema");
    if (canonical !== value) (copy ??= { ...(definition as Record<string, unknown>) })[field] = canonical;
  }
  if (canonicalExtends !== undefined && canonicalExtends !== (definition as { extends?: unknown }).extends) {
    (copy ??= { ...(definition as Record<string, unknown>) }).extends = canonicalExtends;
  }
  // The copies keep the place of the nodes they were built from.
  if (kinds !== definition) inheritSchemaPlaces(kinds, definition);
  if (copy) inheritSchemaPlaces(copy, definition);
  return { kinds, registered: (copy ?? definition) as T };
}

function canonicalTypeRefStrings(
  value: unknown,
  resolveAuthority: ShapeModuleResolver,
  written: WrittenIdResolver,
  /** Whether a `!ref` here names a shape — in a contract or a signature. */
  shapeRefs: boolean,
  /** Whether a written id already naming its module's identity is copied and
   *  marked minted too, so a reader in another scope never resolves it again. */
  markUnchanged = false,
): unknown {
  if (value === null || typeof value !== "object") return value;
  if (isTaggedSentinel(value)) {
    const target = shapeRefs ? refSentinelTarget(value) : undefined;
    if (!target || (target.indexes?.length ?? 0) > 0) return value;
    const module = resolveAuthority(target.alias ?? "Self", target.name);
    if (!module) return value;
    const minted = { $ref: canonicalTypeSchemaId(module, target.name) };
    markMintedSchemaRef(minted);
    return minted;
  }
  if (Array.isArray(value)) {
    let items: unknown[] | undefined;
    value.forEach((item, index) => {
      const read = canonicalTypeRefStrings(item, resolveAuthority, written, shapeRefs, markUnchanged);
      if (read !== item) (items ??= [...value])[index] = read;
    });
    return items ?? value;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  let copy: Record<string, unknown> | undefined;
  const ref = (value as { $ref?: unknown }).$ref;
  if (typeof ref === "string") {
    const minted = mintedRef(value, ref, resolveAuthority, written);
    // A written id naming its module's identity already is left in place.
    if (minted !== undefined && (minted !== ref || markUnchanged)) {
      copy = { ...value, $ref: minted };
      if (minted !== ref) recordAuthoredSchemaRef(copy, ref);
      markMintedSchemaRef(copy);
    }
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === "$ref") continue;
    const read = canonicalTypeRefStrings(child, resolveAuthority, written, shapeRefs, markUnchanged);
    if (read !== child) {
      if (!copy) {
        copy = { ...value };
        carryMintedSchemaRef(value, copy);
      }
      copy[key] = read;
    }
  }
  return copy ?? value;
}

/**
 * The `$ref` a node written as `ref` holds once canonical: an authored
 * `telo://<Self|Alias>/<Type>` resolved in the writer's scope, a written
 * `telo:<Name>/<Type>` to the id of the module the written-id rule answers —
 * the same id where the name is that module's identity — keeping its pointer.
 * Undefined for a `$ref` already minted, a resolved reference's stamp, and one
 * neither resolves.
 */
function mintedRef(
  node: object,
  ref: string,
  resolveAuthority: ShapeModuleResolver,
  written: WrittenIdResolver,
): string | undefined {
  if (holdsMintedSchemaRef(node) || isResolvedReference(node)) return undefined;
  const { shape, pointer } = schemaReferenceParts(ref);
  const suffix = pointer === "#" ? "" : pointer;
  const authored = parseTeloTypeRef(shape);
  if (authored) {
    const module = resolveAuthority(authored.authority, authored.typeName);
    return module ? `${canonicalTypeSchemaId(module, authored.typeName)}${suffix}` : undefined;
  }
  const canonical = parseCanonicalTypeSchemaId(shape);
  const module = canonical ? written(canonical.moduleName) : undefined;
  return module ? `${canonicalTypeSchemaId(module, canonical!.typeName)}${suffix}` : undefined;
}

/** The identity a written canonical id's module name means in a writer's scope. */
type WrittenIdResolver = (name: string) => string | undefined;

/** The written-id rule as `scope` answers it; a scope bound to no graph leaves
 *  every written id as written. */
function writtenIdResolver(scope: Pick<ShapeScope, "writtenModule"> | undefined): WrittenIdResolver {
  return (name) => writtenModuleIdentity(scope?.writtenModule(name));
}

/** A scope answering nothing: every reference stays as written. */
export const NO_SHAPE_SCOPE: ShapeScope = { declaringModule: () => undefined, writtenModule: () => undefined };

/** What canonicalizing a schema reads of its writer's module scope — an
 *  `AliasResolver` answers both. */
export interface ShapeScope {
  /** The module declaring the named shape `typeName` reached through `alias`. */
  declaringModule(alias: string, typeName: string): string | undefined;
  /** The module a written canonical id `telo:<name>/<Type>` names. */
  writtenModule(name: string): WrittenModuleAnswer | undefined;
}

/** The module declaring the named shape `typeName` reached through `alias` in
 *  the writer's scope — the owner a re-export leads to, else the alias's target
 *  (`AliasResolver.declaringModule`). */
export type ShapeModuleResolver = (alias: string, typeName: string) => string | undefined;

/** The slice of the definition registry that tells a named shape's kind. */
export interface ShapeKindSource {
  resolve(kind: string): ResourceDefinition | undefined;
}

/**
 * Stamps `$ref: "telo:<module>/<Type>"` beside every reference to a named shape,
 * the module being the one the WRITER's scope resolves it to. The reference stays
 * a reference; the id travels with it, so a reader holding it — a controller
 * reading another module's declaration included — resolves the shape its writer
 * meant rather than whichever shape of that name a registry happens to hold.
 */
function stampShapeReferences(
  value: unknown,
  resolveAuthority: ShapeModuleResolver,
  ownModule: string | undefined,
  namesShape: (kind: string) => boolean,
): void {
  if (value === null || typeof value !== "object") return;
  if (isTaggedSentinel(value) || (value as { __compiled?: unknown }).__compiled) return;
  if (Array.isArray(value)) {
    for (const item of value) stampShapeReferences(item, resolveAuthority, ownModule, namesShape);
    return;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return;
  if (isResolvedReference(value)) {
    if ((Array.isArray(value.indexes) && value.indexes.length > 0) || !namesShape(value.kind)) return;
    // Stamped already, in its writer's scope: the id travels with the reference.
    if (parseCanonicalTypeSchemaId((value as { $ref?: unknown }).$ref)) return;
    // A bound reference names its declaration whatever scope reads it.
    const bound = referenceBindingOf(value)?.module;
    const module =
      bound ?? (value.alias === undefined || value.alias === "Self" ? ownModule : resolveAuthority(value.alias, value.name));
    if (module) {
      (value as unknown as Record<string, unknown>).$ref = canonicalTypeSchemaId(module, value.name);
      markMintedSchemaRef(value);
    }
    return;
  }
  for (const child of Object.values(value)) stampShapeReferences(child, resolveAuthority, ownModule, namesShape);
}

/**
 * A copy of a named shape's schema with every shape reference nested in it — a
 * resolved `!ref`, the authored `telo://<Self|Alias>/<Type>` or a written
 * `telo:<Name>/<Type>` — made canonical in the declaring module's scope, the
 * form the registry holds a shape in, so whatever validates through it follows
 * the reference. A reference that resolves to nothing stays as written, for the
 * check that reports it; the schema passed in is not changed.
 */
export function canonicalShapeSchema(
  schema: Record<string, any>,
  ownModule: string,
  scope: ShapeScope,
): Record<string, any> {
  const copy = plainCopy(schema) as Record<string, any>;
  canonicalizeInPlace(
    copy,
    (authority, typeName) => (authority === "Self" ? ownModule : scope.declaringModule(authority, typeName)),
    writtenIdResolver(scope),
    ownModule,
    false,
  );
  return copy;
}

function plainCopy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plainCopy);
  if (value === null || typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) out[key] = plainCopy(child);
  carryMintedSchemaRef(value, out);
  return out;
}

export { authoredSchemaRef, carryAuthoredSchemaRef } from "./authored-schema-refs.js";

function canonicalizeInPlace(
  value: unknown,
  resolveAuthority: ShapeModuleResolver,
  written: WrittenIdResolver,
  ownModule: string | undefined,
  // The type field's OWN value is a declared reference slot (`x-telo-ref:
  // Telo.Type`), with its own reference validation and its own editor picker.
  // Only what sits INSIDE it is schema, and only schema is this pass's to
  // canonicalize — rewriting the slot itself would hand the reference checker
  // a shape it is right to reject.
  isSlotRoot: boolean,
): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) canonicalizeInPlace(item, resolveAuthority, written, ownModule, false);
    return;
  }
  const obj = value as Record<string, unknown>;
  // A JSON Pointer into a named shape keeps its pointer; the shape is named as a
  // whole shape is.
  const ref = obj.$ref;
  const minted = typeof ref === "string" ? mintedRef(obj, ref, resolveAuthority, written) : undefined;
  if (minted !== undefined) {
    if (minted !== ref) {
      recordAuthoredSchemaRef(obj, ref as string);
      obj.$ref = minted;
    }
    markMintedSchemaRef(obj);
  }
  // A reference the tag left behind. Rewritten in place rather than replaced,
  // so a node that carried siblings (a `title`, a `description`) keeps them —
  // a `$ref` beside other keywords is ordinary JSON Schema.
  const named = resolvedRefInSchema(obj);
  if (named) {
    const module = named.alias === undefined ? ownModule : resolveAuthority(named.alias, named.name);
    // An unresolvable alias is left exactly as written: `validateReferences`
    // is what reports a reference that names nothing, and guessing a module
    // here would turn a typo into a `$ref` that resolves to the wrong shape.
    if (module) {
      const canonical = canonicalTypeSchemaId(module, named.name);
      markMintedSchemaRef(obj);
      if (isSlotRoot) {
        // At the slot root the reference STAYS a reference — the canonical id
        // is stamped beside it. That is what makes the resolver alias-aware
        // here: it reads the module off the id instead of matching a bare
        // `metadata.name` across a flattened list, where two libraries
        // declaring a shape of the same name collide silently.
        obj.$ref = canonical;
      } else {
        delete obj[RESOLVED_REFERENCE_MARKER];
        delete obj.kind;
        delete obj.name;
        delete obj.alias;
        delete obj.indexes;
        obj.$ref = canonical;
      }
    }
  }
  for (const key of Object.keys(obj)) canonicalizeInPlace(obj[key], resolveAuthority, written, ownModule, false);
}

/**
 * A template body entry with every schema id in its schema, contract and
 * signature fields — `telo://<Self|Alias>/<Type>` and a written
 * `telo:<Name>/<Type>` — minted in the scope of `ownModule`, the module whose
 * definition writes the body. No pass canonicalizes a body entry, so each
 * reader takes it through here before reading it, and a consumer's forward
 * view carries the ids minted here rather than resolving them where the
 * consumer stands. A `!ref` stays as written. Only the containers on the way to
 * a minted id are copied; with none the entry itself is returned.
 */
export function withCanonicalBodySchemaIds<T extends object>(
  entry: T,
  ownModule: string | undefined,
  scope: ShapeScope | undefined,
): T {
  const resolveAuthority: ShapeModuleResolver = (authority, typeName) =>
    authority === "Self" ? ownModule : scope?.declaringModule(authority, typeName);
  const written = writtenIdResolver(scope);
  let copy: Record<string, unknown> | undefined;
  for (const field of [...SCHEMA_FIELDS, ...SIGNATURE_FIELDS]) {
    const value = (entry as Record<string, unknown>)[field];
    const canonical = canonicalTypeRefStrings(value, resolveAuthority, written, false, true);
    if (canonical !== value) (copy ??= { ...(entry as Record<string, unknown>) })[field] = canonical;
  }
  if (!copy) return entry;
  inheritSchemaPlaces(copy, entry);
  return copy as T;
}

/**
 * A copy of a type field written inside a template body, with every `!ref` it
 * holds — at its root, inside `properties`, inside `$defs`, at any depth —
 * replaced by the canonical `{ $ref: "telo:<module>/<type>" }`.
 *
 * A body entry is still authoring data when the definition is read: the loader
 * resolves no `!ref` inside a `Telo.Definition`, and the pass above walks only a
 * manifest's own type fields. A reader resolving the contract of the call a body
 * makes gets the same canonical form a registered resource carries, so a named
 * shape there is resolved rather than read as a schema that constrains nothing.
 * `resolveModule` answers an alias in the declaring module's scope; an alias it
 * cannot answer is left as written.
 */
export function withCanonicalRefSentinels(
  value: unknown,
  ownModule: string | undefined,
  resolveModule: ShapeModuleResolver,
): unknown {
  const target = refSentinelTarget(value);
  if (target) {
    const module =
      target.alias === undefined || target.alias === "Self" ? ownModule : resolveModule(target.alias, target.name);
    if (!module) return value;
    const minted = { $ref: canonicalTypeSchemaId(module, target.name) };
    markMintedSchemaRef(minted);
    return inheritSchemaPlace(minted, value as object);
  }
  if (Array.isArray(value)) {
    return inheritSchemaPlace(
      value.map((item) => withCanonicalRefSentinels(item, ownModule, resolveModule)),
      value,
    );
  }
  if (value === null || typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = withCanonicalRefSentinels(child, ownModule, resolveModule);
  }
  carryAuthoredSchemaRef(value, out);
  return inheritSchemaPlace(out, value);
}

/**
 * A callable declaration read as written, with its signature as an analysis
 * reads it: a copy whose `params` / `returns` name every shape by its canonical
 * id, read off the declaring module's alias scope alone, as the registry's copy
 * of a kind document is — so it is the same in every configuration.
 */
export function withCanonicalSignature(
  manifest: ResourceManifest,
  aliases?: AliasResolver,
  aliasesByModule?: Map<string, AliasResolver>,
): ResourceManifest {
  const record = manifest as Record<string, unknown>;
  if (!SIGNATURE_FIELDS.some((field) => record[field] !== undefined)) return manifest;
  const ownModule = (manifest.metadata as { module?: string } | undefined)?.module;
  const resolver = moduleAliasScope(manifest.metadata, aliases, aliasesByModule);
  const resolveModule = (alias: string) => resolver?.moduleForAlias(alias);
  const copy: Record<string, unknown> = { ...record };
  for (const field of SIGNATURE_FIELDS) {
    if (copy[field] !== undefined) copy[field] = withCanonicalRefSentinels(copy[field], ownModule, resolveModule);
  }
  const resolveAuthority = (authority: string) => (authority === "Self" ? ownModule : resolveModule(authority));
  const written = writtenIdResolver(resolver);
  for (const field of SIGNATURE_FIELDS) canonicalizeInPlace(copy[field], resolveAuthority, written, ownModule, false);
  return copy as unknown as ResourceManifest;
}

/**
 * A resolved `!ref` sitting where a schema belongs, or null.
 *
 * Recognised by the resolved-reference marker: Phase 2.5 writes
 * `{__ref, kind, name, alias?}` and nothing else, and a node carrying JSON Schema keywords is a schema that happens to be
 * beside one rather than a reference. Being conservative here is the safe
 * direction — a node this declines to rewrite stays a reference for
 * `validateReferences` to judge, while one it rewrote wrongly would silently
 * become a different shape.
 */
function resolvedRefInSchema(
  obj: Record<string, unknown>,
): { name: string; alias?: string } | null {
  if (!isResolvedReference(obj)) return null;
  // A family member names no shape.
  if (Array.isArray(obj.indexes) && obj.indexes.length > 0) return null;
  for (const key of Object.keys(obj)) {
    // `$ref` is allowed so the pass is idempotent at a slot root, where the id
    // is stamped BESIDE the reference rather than replacing it.
    if (
      key !== RESOLVED_REFERENCE_MARKER &&
      key !== "kind" &&
      key !== "name" &&
      key !== "alias" &&
      key !== "indexes" &&
      key !== "$ref"
    ) {
      return null;
    }
  }
  return typeof obj.alias === "string"
    ? { name: obj.name, alias: obj.alias }
    : { name: obj.name };
}
