// What shape a type field holds or names: the kind documents read for which
// kinds are data shapes, a name, reference or inline declaration resolved to its
// JSON Schema with `extends` folded in, and the declaration a bound reference
// names.

import {
  mergeTypeSchemas,
  parseCanonicalTypeSchemaId,
  X_TELO_TYPE,
  type ResourceDefinition,
} from "@telorun/sdk";
import { KERNEL_BUILTINS } from "./builtins.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import { declaredShapeOf } from "./derived-shape.js";
import { kindRole, type DefResolver } from "./extends-resolution.js";
import { kindDeclarationOf } from "./kind-declaration.js";
import { isResolvedReference } from "./resolved-reference.js";
import { withJoinedRootContext } from "./root-context-inheritance.js";
import { referenceLookup, scopeReadAt, type ReferenceName } from "./scoped-name-resolver.js";

interface KindIndex {
  readonly byName: ReadonlyMap<string, readonly ResourceDefinition[]>;
  isType(definition: ResourceDefinition): boolean;
}

const kindIndexes = new WeakMap<object, { documents: readonly unknown[]; index: KindIndex }>();

/** The kind documents in scope by name, and each one's role,
 *  memoized per request object and asked lazily. */
function kindIndexOf(declarations: DeclarationRequests): KindIndex {
  const documents = declarations.kindDocuments();
  const cached = kindIndexes.get(declarations);
  if (cached && cached.documents === documents) return cached.index;
  const byName = new Map<string, ResourceDefinition[]>();
  const canonical = new Map<string, ResourceDefinition>();
  for (const def of [...KERNEL_BUILTINS, ...documents]) {
    const declared = kindDeclarationOf(def);
    const name = declared?.metadata?.name;
    if (!declared || typeof name !== "string") continue;
    const list = byName.get(name);
    if (list) list.push(declared);
    else byName.set(name, [declared]);
    const module = declared.metadata.module;
    if (typeof module === "string" && !canonical.has(`${module}.${name}`)) canonical.set(`${module}.${name}`, declared);
  }
  // `extends` as written, read in the declaring module: `Self` and its own name,
  // a built-in, an import alias through that module's `Telo.Import`, else a
  // canonical kind.
  const resolve: DefResolver = (kind, from) => {
    const dot = kind.lastIndexOf(".");
    if (dot < 0) return undefined;
    const prefix = kind.slice(0, dot);
    const name = kind.slice(dot + 1);
    const writer = from?.metadata?.module;
    if (prefix === "Self" || prefix === writer) return writer ? canonical.get(`${writer}.${name}`) : undefined;
    if (prefix === "Telo") return canonical.get(kind);
    const imported = writer ? declarations.names.inModule(prefix, writer) : undefined;
    const target =
      imported?.kind === "Telo.Import"
        ? (imported.metadata as { resolvedModule?: unknown } | undefined)?.resolvedModule
        : undefined;
    return canonical.get(`${typeof target === "string" ? target : prefix}.${name}`);
  };
  const types = new Map<ResourceDefinition, boolean>();
  const index: KindIndex = {
    byName,
    isType: (definition) => {
      let known = types.get(definition);
      if (known === undefined) types.set(definition, (known = kindRole(definition, resolve) === "Telo.Type"));
      return known;
    },
  };
  kindIndexes.set(declarations, { documents, index });
  return index;
}

/**
 * Whether a kind is a data shape: a kind of that name whose role, its own
 * or inherited along `extends`, is `Telo.Type` — the kernel built-ins plus every
 * definition in scope.
 *
 * Derived from the role, never from the kind's spelling: which kinds are
 * data shapes is a topology fact the analyzer must read off `Telo.Definition`
 * docs, not guess from a name.
 *
 * Read by name, not fully-qualified kind, because a resource writes its kind
 * through whatever alias its file declares (`Telo.JsonSchema`,
 * `Shapes.JsonSchema`) while the definition knows only its own module and name.
 * An `extends` is resolved exactly, in the module that wrote it, so a parent of
 * the same name in another module is never the one inherited from.
 */
export function isTypeKind(kind: unknown, declarations: DeclarationRequests): boolean {
  if (typeof kind !== "string") return false;
  const index = kindIndexOf(declarations);
  return (index.byName.get(kind.slice(kind.lastIndexOf(".") + 1)) ?? []).some(index.isType);
}

/**
 * Resolve a type field value (string name, inline type, or raw schema) to a JSON Schema.
 * - String: look up the named type by name (Telo.JsonSchema resources)
 * - Object with `kind` + `schema`: inline type definition → return the `schema`
 * - Object with `type` or `properties`: raw JSON Schema, return as-is
 */
/**
 * The schema a type field holds or names. `reader` is the declaration the field
 * is written in: a name written in a scope member reads its scope first, where
 * a member shadows a module-level type of the same name.
 */
export function resolveTypeFieldToSchema(
  value: unknown,
  declarations: DeclarationRequests,
  reader?: Record<string, any>,
  ancestry: ReadonlySet<string> = new Set(),
): Record<string, any> | undefined {
  if (!value) return undefined;

  if (typeof value === "string") {
    // Cycle guard: a type already on the resolution path can't extend back into it.
    if (ancestry.has(value)) return undefined;
    // Named type reference — find a Telo.Type resource by name
    const isShape = (m: Record<string, any>): boolean =>
      isTypeKind(m.kind, declarations) && declaredShapeOf(m, declarations) !== undefined;
    const names = declarations.names;
    const member = names.scopeMember(value, scopeReadAt(reader));
    const typeManifest = (
      member ? (isShape(member) ? member : undefined) : names.declarationsOf(value).find(isShape)
    ) as Record<string, any> | undefined;
    if (!typeManifest) return undefined;
    return applyExtends(
      declaredShapeOf(typeManifest, declarations)!,
      typeManifest.extends,
      declarations,
      new Set(ancestry).add(value),
      reader,
    );
  }

  if (typeof value === "object" && value !== null) {
    const obj = value as Record<string, any>;
    // A reference written in a scope member names its scope's member first,
    // whatever module-level id the canonical pass stamped beside it.
    const written = isResolvedReference(value) ? value : undefined;
    if (written?.bound) {
      const bound = boundDeclaration(written, declarations);
      const boundShape = bound && isTypeKind(bound.kind, declarations) ? declaredShapeOf(bound, declarations) : undefined;
      if (!bound || !boundShape) return undefined;
      return applyExtends(boundShape, bound.extends, declarations, new Set(ancestry).add(written.name), reader);
    }
    if (
      written &&
      (written.alias === undefined || written.alias === "Self") &&
      declarations.names.scopeMember(written.name, scopeReadAt(reader))
    ) {
      return resolveTypeFieldToSchema(written.name, declarations, reader, ancestry);
    }
    // A canonical, module-scoped id — what `resolveSchemaTypeRefs` normalizes
    // both the reference tag and the legacy `telo://` authority form into.
    //
    // This is the ALIAS-AWARE path, and it is why the canonical form exists:
    // the id names the OWNING MODULE, so two libraries declaring a shape of the
    // same name stay distinct. The bare-name lookup below cannot do that — it
    // matches the first manifest with that `metadata.name` in a flattened list,
    // which is how an alias got silently dropped.
    const canonical = parseCanonicalTypeSchemaId(obj.$ref);
    if (canonical) {
      if (ancestry.has(obj.$ref)) return undefined;
      const owned = declarations.names
        .declarationsOf(canonical.typeName)
        .find(
          (m) =>
            (m.metadata as { module?: unknown }).module === canonical.moduleName &&
            isTypeKind(m.kind, declarations) &&
            declaredShapeOf(m, declarations) !== undefined,
        ) as Record<string, any> | undefined;
      if (owned) {
        return applyExtends(
          declaredShapeOf(owned, declarations)!,
          owned.extends,
          declarations,
          new Set(ancestry).add(obj.$ref),
          reader,
        );
      }
      // A shape no declaration of the set carries — one an analysis extracted
      // from a library's export — answered by the host holding its shapes.
      const registered = declarations.shapes?.(obj.$ref);
      if (registered) return registered;
      // A module this analysis holds nothing of: the id names a shape it cannot
      // see, never one of the same name in another module.
      return undefined;
    }
    // Inline type resource: { kind: "Telo.JsonSchema", schema: {...} }
    if (obj.schema && typeof obj.schema === "object") {
      return applyExtends(obj.schema as Record<string, any>, obj.extends, declarations, ancestry, reader);
    }
    // Raw JSON Schema (has type or properties, or names a value type — a
    // stream's contract is `{ x-telo-type: { name: Telo.Stream, of } }` alone)
    if (obj.type || obj.properties || obj[X_TELO_TYPE] !== undefined) {
      return obj;
    }
    // Named type reference resolved from a `!ref` → { kind, name }. Reached only
    // where the canonical rewrite could not run (a scope whose aliases are not in
    // hand); resolves by bare name, as it always has.
    if (isResolvedReference(obj)) {
      return resolveTypeFieldToSchema(obj.name, declarations, reader, ancestry);
    }
  }

  return undefined;
}

/**
 * Fold a `Telo.JsonSchema`'s `extends` parents into its own schema, matching the
 * runtime `type` controller exactly — both call the shared `mergeTypeSchemas`, so
 * static analysis and runtime validation can never disagree on a type's effective
 * shape. Without this the analyzer would see only a child type's own properties
 * and reject valid access to an inherited field with a false `CEL_UNKNOWN_FIELD`.
 * `ancestry` carries the resolution path for cycle detection (siblings share it
 * unmutated, so diamond inheritance still re-includes a shared grandparent).
 */
function applyExtends(
  ownSchema: Record<string, any>,
  extendsField: unknown,
  declarations: DeclarationRequests,
  ancestry: ReadonlySet<string>,
  reader: Record<string, any> | undefined,
): Record<string, any> {
  return foldTypeExtends(ownSchema, extendsField, (parent) =>
    resolveTypeFieldToSchema(parent, declarations, reader, ancestry),
  );
}

/** A shape's own schema with each `extends` parent `resolveParent` resolves
 *  folded in, parents first — the merge the kernel's type controller makes,
 *  with the root `x-telo-context`s joined as a kind's are. A parent that
 *  resolves to nothing is left out. */
export function foldTypeExtends(
  ownSchema: Record<string, any>,
  extendsField: unknown,
  resolveParent: (parent: unknown) => Record<string, any> | undefined,
): Record<string, any> {
  if (!extendsField) return ownSchema;
  const parents = Array.isArray(extendsField) ? extendsField : [extendsField];
  const resolved: Record<string, any>[] = [];
  for (const parent of parents) {
    const parentSchema = resolveParent(parent);
    if (parentSchema) resolved.push(parentSchema);
  }
  if (resolved.length === 0) return ownSchema;
  const chain = [...resolved, ownSchema];
  return withJoinedRootContext(mergeTypeSchemas(chain) as Record<string, any>, chain);
}

/** The declaration a bound reference names, among every declaration held. */
export function boundDeclaration(ref: ReferenceName, declarations: DeclarationRequests): Record<string, any> | undefined {
  const lookup = referenceLookup(ref, undefined, () => undefined);
  if (lookup?.by !== "bound") return undefined;
  const names = declarations.names;
  return (lookup.within ? names.resolve(ref.name, lookup.module, lookup.within) : names.inModule(ref.name, lookup.module, lookup.importPath)) as
    | Record<string, any>
    | undefined;
}
