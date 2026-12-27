export { extractAccessChains, validateChainAgainstSchema } from "@telorun/templating";
import {
  enclosingKeys,
  fieldPlace,
  placeAt,
  READS_IDENTITY,
  type ReadPlace,
  type ReadReporter,
  type ReferentPlace,
  type ReferentReads,
} from "./read-place.js";
import { CEL_ENGINE, isRefSentinel, isTaggedSentinel, PATH_ENGINE } from "@telorun/templating";
import {
  isLiveSlot,
  mergeTypeSchemas,
  parseCanonicalTypeSchemaId,
  parseTeloTypeRef,
  X_TELO_TYPE,
  type ResourceDefinition,
  type ResourceManifest,
} from "@telorun/sdk";
import { TYPE_CONSTRAINING_KEYWORDS } from "@telorun/cel";
import { KERNEL_BUILTINS } from "./builtins.js";
import { CONTEXT_FROM_PATH_TEMPLATE, pathTemplateParams } from "./context-from-path-template.js";
import { CONTEXT_FROM_REFERRER, fromReferrerOwnKeywords, TYPING_ANNOTATIONS } from "./context-from-referrer.js";
import { CONTEXT_REF_FROM, crossesSlotFrom, refFromPaths } from "./context-ref-from.js";
import { undeclaredRootsOf } from "./context-undeclared-roots.js";
import { CONTEXT_WITHHELD, withheldOnly, withheldReason } from "./context-withheld.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { ELEMENT_FROM_ITEM } from "./element-from-item.js";
import { kindRole, type DefResolver } from "./extends-resolution.js";
import { answersCaller, entryPointOf } from "./role-roster.js";
import { kindDeclarationOf } from "./kind-declaration.js";
import { referenceLookup, scopeReadAt, type ReferenceName } from "./scoped-name-resolver.js";
import { listRequests, type DeclarationRequests } from "./declaration-requests.js";
import { argumentRecordSchema, readParams } from "./callable-signature.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { withRefSlotsAsReadings } from "./ref-slot-reading.js";
import { withJoinedRootContext } from "./root-context-inheritance.js";
import { inlineNamedShapes } from "./schema-compat.js";
import { canonicalShapeSchema } from "./resolve-schema-type-refs.js";
import type { WrittenModuleAnswer } from "./written-schema-id.js";
import { schemaReferenceParts } from "./schema-reference.js";
import { inheritSchemaPlaces } from "./schema-provenance.js";
import { dispatchTargetOf } from "./template-body.js";
import { valueDerivedContract, valueDerivedSlot } from "./value-derived-contract.js";
import { elementOfCollection, schemaAtTypePath } from "./type-path.js";
// Where CEL is evaluated is one reader (`eval-paths.ts`), and the region half of
// it moved there so the scope walk and the `x-telo-eval` walk answer the same
// question in one place. Re-exported: this module is where every existing
// consumer imports them from.
export { extractCelRegionScopes, pathMatchesScope } from "./eval-paths.js";
import {
  contextRegionsOf,
  scopeMatchOf,
  type NamedShapeLookup,
} from "./eval-paths.js";
import { isResolvedReference } from "./resolved-reference.js";
import {
  declarationValuesAt,
  readDeclarationValuesAt,
  type DeclarationValue,
  type ProjectionTrail,
} from "./schema-projection.js";
import { namedShapeReading } from "./named-shape-reading.js";
import { declaredShapeOf } from "./derived-shape.js";
import { concreteSegments, resolveContractValueSchemas, synthesisOf, type ValueSchemaHost } from "./value-schema-slot.js";

/** True when a node's value is decided at load or dispatch rather than written
 *  — a tagged sentinel (`!cel`, `!sql`, an embed) or an already-compiled value.
 *  A schema position holding one declares a shape nothing static can read. */
function isDynamicNode(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const node = value as Record<string, unknown>;
  return node.__tagged === true || node.__compiled !== undefined;
}

/** Replace every dynamically-valued property with an OPEN schema, so the name is
 *  in scope with its members unconstrained. */
function openDynamicProperties(
  props: Record<string, any> | undefined,
): Record<string, any> | undefined {
  if (!props || typeof props !== "object") return props;
  let out: Record<string, any> | undefined;
  for (const [key, value] of Object.entries(props)) {
    if (!isDynamicNode(value)) continue;
    out ??= { ...props };
    out[key] = {};
  }
  return out ?? props;
}

/** Each property map read once per writing module. */
const canonicalMaps = new WeakMap<object, Map<string, Record<string, any>>>();

/**
 * A property map an author wrote as schemas, read in the scope of the module
 * that wrote it: each `telo://<Alias>/<Type>` reference beneath it made the
 * canonical `telo:<module>/<Type>`, a recursive shape staying a reference. One
 * naming nothing stays as written, for the reference finding at its node.
 */
function writtenSchemaMap(
  map: Record<string, any>,
  holder: Record<string, any> | undefined,
  opts: ContextResolveOpts,
): Record<string, any> {
  if (!holdsAuthoredShapeReference(map)) return map;
  const declared = (holder?.metadata ?? opts.manifestRoot?.metadata) as { module?: unknown } | undefined;
  const metadata = typeof declared?.module === "string" ? declared : opts.writtenIn ? { module: opts.writtenIn } : undefined;
  const module = metadata?.module;
  if (typeof module !== "string") return map;
  let byModule = canonicalMaps.get(map);
  if (!byModule) canonicalMaps.set(map, (byModule = new Map()));
  const known = byModule.get(module);
  if (known) return known;
  const scope = moduleAliasScope(metadata, opts.aliases, opts.aliasesByModule);
  const canonical = canonicalShapeSchema(map, module, {
    declaringModule: (alias, name) => scope?.declaringModule?.(alias, name),
    writtenModule: (name) => scope?.writtenModule?.(name),
  });
  inheritSchemaPlaces(canonical, map);
  byModule.set(module, canonical);
  return canonical;
}

function holdsAuthoredShapeReference(value: unknown): boolean {
  if (!value || typeof value !== "object" || isDynamicNode(value)) return false;
  if (Array.isArray(value)) return value.some(holdsAuthoredShapeReference);
  const ref = (value as { $ref?: unknown }).$ref;
  if (typeof ref === "string" && parseTeloTypeRef(schemaReferenceParts(ref).shape) !== undefined) return true;
  return Object.values(value).some(holdsAuthoredShapeReference);
}

/** Turns an ordered parameter list into a CEL scope. */
export const PARAMETERS_FROM_ANNOTATION = "x-telo-context-parameters-from";

/**
 * True when a context node is a PARAMETER SCOPE — the annotation sits on the
 * node itself. Such a scope REPLACES the kernel globals (`variables`, `secrets`,
 * `resources`, `ports`, `module`) and every per-site binding (`steps`, `inputs`,
 * `error`) rather than extending them: what it evaluates depends on its
 * arguments alone, which is what lets it be typed from its signature and
 * evaluated with nothing else bound.
 */
export function isParameterScope(context: Record<string, any> | undefined): boolean {
  return typeof context?.[PARAMETERS_FROM_ANNOTATION] === "string";
}

/** A module's alias table, as the context readers ask it. */
export interface ContextAliasScope {
  resolveKind(kind: string): string | undefined;
  /** The module declaring `name` that `alias` reaches, re-exports followed. */
  declaringModule?(alias: string, name: string): string | undefined;
  /** The module a written canonical id `telo:<name>/<Type>` names. */
  writtenModule?(name: string): WrittenModuleAnswer | undefined;
}

export interface ContextResolveOpts {
  /** When provided, used to resolve `x-telo-context-from-root` annotations against the
   *  root manifest. When omitted, defaults to `manifestItem`. */
  manifestRoot?: Record<string, any>;
  /** The object holding the field the context is declared on: where
   *  `x-telo-context-ref-from` reads its sibling reference. `manifestItem` when
   *  omitted, for a caller whose context sits on a field of that item. */
  contextHolder?: Record<string, any>;
  /** Where {@link contextHolder} sits: the declaration it is part of and its
   *  concrete path there (`""` the declaration itself) — what an
   *  `x-telo-context-from` path is walked from, so it can cross the
   *  declaration's reference sites. Absent, the path is read on the holder
   *  alone. */
  contextHolderAt?: { readonly root: Record<string, any>; readonly path: string };
  /** When provided alongside `aliases`, used to resolve `x-telo-context-from-ref-kind`
   *  annotations: read a kind name from a path on `manifestRoot` and return the
   *  declared definition's `<field>` schema. */
  defs?: {
    resolve(kind: string): Record<string, any> | undefined;
    /** A registered named shape by its canonical id — how a signature's nested
     *  `!ref` is seen through. Optional so a caller holding no registry can still
     *  resolve the other annotations. */
    schemaForId?(id: string): Record<string, any> | undefined;
    /** The author-facing schema, inheritance resolved. Falls back to the
     *  definition's own `schema` when absent. */
    effectiveSchemaOf?(definition: any): Record<string, unknown> | undefined;
    /** What a definition means along `extends`. */
    effectiveKindOf?(definition: any): { readonly status?: Record<string, any> } | undefined;
  };
  aliases?: ContextAliasScope;
  /** Per-declaring-module alias tables, so a kind read off a forwarded
   *  definition resolves in the module that wrote it. */
  aliasesByModule?: ReadonlyMap<string, ContextAliasScope>;
  /** The declarations a named type or a reference is read from. */
  declarations?: DeclarationRequests;
  /** A named shape by its id; absent, the registry's (`defs.schemaForId`). */
  shapes?: NamedShapeLookup;
  /** The module that wrote a declaration carrying no module of its own — a
   *  template body entry's, the definition's declaring module. */
  writtenIn?: string;
  /** The concrete path on `manifestRoot` of the expression being typed — where
   *  a reference `x-telo-context-ref-from` follows is read. */
  sitePath?: string;
  /** How an `x-telo-context-ref-from` subpath crosses the reference slots of the
   *  declarations it walks, and reads the type field it ends on. Absent, the
   *  subpath is read inside the referenced declaration alone. */
  referenceHost?: ValueSchemaHost;
}

/**
 * Resolve a type field value (string name, inline type, or raw schema) to a JSON Schema.
 * - String: look up the named type by name (Telo.JsonSchema resources)
 * - Object with `kind` + `schema`: inline type definition → return the `schema`
 * - Object with `type` or `properties`: raw JSON Schema, return as-is
 */
/** What a reader with no declarations reads: no named type resolves. */
const NO_DECLARATIONS: DeclarationRequests = listRequests([]);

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

/** The expression a `!cel` or `!path` field value holds — its sentinel or its
 *  compiled value — or null. Any other tag builds something other than the value of one
 *  expression, and a plain string is text. */
function celExprSource(raw: unknown): string | null {
  if (isTaggedSentinel(raw)) return raw.engine === CEL_ENGINE || raw.engine === PATH_ENGINE ? raw.source.trim() : null;
  if (raw && typeof raw === "object" && (raw as { __compiled?: unknown }).__compiled === true) {
    const source = (raw as { source?: unknown }).source;
    return typeof source === "string" ? source.trim() : null;
  }
  return null;
}

/** Member-access chain for a bare dotted-identifier expression
 *  (`inputs.user.tags` → ["inputs","user","tags"]). Returns null for anything
 *  else (literals, calls, indexing, comprehensions) — those are not statically
 *  reducible to a single typed path. */
function purePathChain(raw: unknown): string[] | null {
  const expr = celExprSource(raw);
  if (expr == null) return null;
  if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(expr)) return null;
  return expr.split(".");
}

/** Walk a member-access chain through a JSON Schema (descending `properties`)
 *  and return the terminal node, or undefined when the path leaves typed schema. */
function schemaAtChain(
  chain: string[],
  root: Record<string, any>,
): Record<string, any> | undefined {
  let cur: Record<string, any> | undefined = root;
  for (const key of chain) {
    if (!cur || typeof cur !== "object") return undefined;
    const props = cur.properties as Record<string, any> | undefined;
    if (!props || !(key in props)) return undefined;
    cur = props[key] as Record<string, any>;
  }
  return cur && typeof cur === "object" ? cur : undefined;
}

/**
 * The schema of a sibling collection expression, when statically known.
 *
 * Resolves `inputs.*` chains against the resource's DECLARED contract, falling
 * back to the legacy `inputs:` property map some kinds still carry. Reading the
 * contract is what makes this work at all for a kind that declares `inputType:`
 * — resolving only the property map left `item` untyped in every such kind,
 * silently, which reads as "element typing is permissive here" rather than as a
 * gap. Returns undefined for a non-chain or untyped collection, and the caller
 * substitutes `dyn` rather than inventing an element type.
 */
function resolveCollectionSchema(
  manifestRoot: Record<string, any>,
  field: string,
  declarations: DeclarationRequests | undefined,
): Record<string, any> | undefined {
  const chain = purePathChain(manifestRoot?.[field]);
  if (!chain || chain[0] !== "inputs") return undefined;
  const root = inputsContractSchema(manifestRoot, declarations);
  if (!root) return undefined;
  return schemaAtChain(chain.slice(1), root);
}

/** What `inputs` is typed as for a collection chain: the declared contract,
 *  else the legacy `inputs:` property map. */
function inputsContractSchema(
  manifestRoot: Record<string, any>,
  declarations: DeclarationRequests | undefined,
): Record<string, any> | undefined {
  const declared = resolveTypeFieldToSchema(manifestRoot.inputType, declarations ?? NO_DECLARATIONS, manifestRoot);
  if (declared && typeof declared === "object") return declared;
  return manifestRoot.inputs && typeof manifestRoot.inputs === "object"
    ? { type: "object", properties: manifestRoot.inputs }
    : undefined;
}

/** What ITERATING a collection schema yields — the one element reader. */
export { elementOfCollection };

/**
 * True when a context binding naming this collection must NOT be bound.
 *
 * A binding that re-exposes the collection can only hand over the value the
 * consumer is already draining, and passing that on is an ordinary
 * pass-through no member-access rule catches — so the drain is silent. `live` is
 * exactly the property that makes a value unsafe to re-expose, and it is already
 * in the vocabulary, so no consumer names a type to decide this.
 */
function collectionBindingWithheld(
  schema: Record<string, any>,
  manifestRoot: Record<string, any>,
  declarations: DeclarationRequests | undefined,
): boolean {
  const from = schema?.["x-telo-context-collection-from"] as string | undefined;
  if (!from) return false;
  return isLiveSlot(resolveCollectionSchema(manifestRoot, from, declarations));
}

/**
 * Resolves `x-telo-context-*` annotations in a context schema using the concrete
 * manifest item (per-scope) and the manifest root.
 *
 * Annotation forms:
 *
 * - `x-telo-context-from`: navigates `manifestItem.<path>` and treats the resolved
 *   value as a **property map** (keys → sub-schemas) that is merged into the
 *   annotated node's properties. Used for HTTP-style scopes where the navigated
 *   value is itself a map of variable names.
 *
 *   Example: `x-telo-context-from: "request/schema"` reads `manifestItem.request.schema`
 *   (= `{ query: {...}, body: {...}, … }`) and merges those keys as named properties
 *   of the context node.
 *
 * - `x-telo-context-from-root`: navigates `manifestRoot.<path>` and **replaces** the
 *   annotated node's schema with the resolved value. Used on individual property
 *   schemas (e.g. `properties.self`) where the resolved value is a single variable's
 *   full schema, not a property map. When the path holds nothing, the node keeps
 *   the schema keywords it declares itself (none: untyped).
 *
 *   Example: `properties.self.x-telo-context-from-root: "schema"` reads
 *   `manifestRoot.schema` and uses it as the schema of the `self` CEL variable.
 *
 * - `x-telo-context-from-ref-kind`: reads a KIND from `manifestRoot.<refPath>` —
 *   a field holding a kind name, or a definition's dispatch slot holding a
 *   `!ref` to a `resources:` entry (whose kind it is) — and returns the
 *   `<field>` schema (e.g. `outputType`/`inputType`) the entry itself declares,
 *   else the one the kind's definition declares. Used to type `result` against
 *   the dispatch target's declared output shape.
 *
 *   Syntax: `<refPath>#<field>` — slashes traverse the manifest tree.
 *
 *   Example: `x-telo-context-from-ref-kind: "provide#outputType"` resolves
 *   `manifestRoot.provide` (`!ref source`) to the entry named `source`, and
 *   returns its `outputType` schema, or its kind's.
 *
 *   Accepts either a single string or an array of strings. With an array, slots
 *   are tried in order and the first one that resolves to a usable schema wins —
 *   used by `result:` to find its dispatch target under whichever entry-point
 *   field (`provide:` or `invoke:`) the definition declares.
 *
 * - `x-telo-context-ref-from`: a path, or ordered alternatives, read from the
 *   context holder as data to its first reference slot and across each slot —
 *   the field it ends on types the node ({@link readRefFromPath}). Where the
 *   path holds nothing the node keeps its own keywords; where no alternative
 *   names anything a withheld node stays withheld.
 *
 * **Fallback chain.** When both `x-telo-context-from-root` and
 * `x-telo-context-from-ref-kind` are present on the same node, the resolver tries
 * `from-root` first; if that produces no usable schema, it falls back to `from-ref-kind`.
 * This lets a definition declare typing from its own field with a sibling-kind fallback
 * (e.g. `inputType` direct → `extends`-declared abstract's `inputType`).
 */
export function resolveContextAnnotations(
  schema: Record<string, any>,
  manifestItem: Record<string, any>,
  opts?: ContextResolveOpts,
): Record<string, any> {
  if (!schema || typeof schema !== "object") return schema;

  const normalizedOpts: ContextResolveOpts = opts ?? {};
  const {
    manifestRoot = manifestItem,
    contextHolder = manifestItem,
    defs,
    aliases,
    aliasesByModule,
    declarations,
    shapes,
    sitePath,
    referenceHost,
  } = normalizedOpts;

  const from = schema["x-telo-context-from"] as string | undefined;
  if (from) {
    // The path is read from the context holder and may cross the reference
    // sites of the declarations it walks (`reader/params`: the declaration the
    // holder's `reader` names, then its `params`). Where it lands decides how the value is read:
    // at a reference site it is a TYPE, whose properties the node takes; at any
    // other field it is a property MAP, its entries the properties. A value an
    // expression computes — the map, or a crossing that cannot be resolved here
    // — leaves the node OPEN: not knowing is not knowing it is empty, and
    // reporting `request.body` as undefined would blame the reader for the
    // writer's dynamism.
    const open = { ...schema, properties: { ...(schema.properties ?? {}) }, additionalProperties: true };
    const reading = readContextFrom(from, contextHolder, normalizedOpts);
    if (reading.unresolved) return open;
    const properties: Record<string, any> = {};
    let required: string[] | undefined;
    for (const { value, holder, atReference, typeTail, at } of reading.values) {
      // A value at a synthesizing node — a reference included, read whole —
      // stands for the schema it computes.
      const synthesized =
        !typeTail?.length && at !== undefined && referenceHost
          ? synthesisOf(referenceHost).schemaAt(holder, concreteSegments(at))
          : undefined;
      if (synthesized) {
        if (synthesized.additionalProperties !== false) return open;
        Object.assign(properties, synthesized.properties ?? {});
        if (Array.isArray(synthesized.required)) required = [...(required ?? []), ...synthesized.required];
        continue;
      }
      if (isDynamicNode(value)) return open;
      if (atReference) {
        const declared =
          referenceHost?.typeSchemaOf(value, holder) ??
          resolveTypeFieldToSchema(value, declarations ?? NO_DECLARATIONS, holder);
        if (!declared || typeof declared !== "object") return open;
        // A tail naming nothing in the type leaves the node as it declares itself.
        const type = typeTail?.length
          ? schemaAtTypePath(declared, typeTail, shapes ?? defs?.schemaForId?.bind(defs) ?? referenceHost?.shapes)
          : declared;
        if (!type) return schema;
        Object.assign(properties, openDynamicProperties(type.properties as Record<string, any> | undefined) ?? {});
        if (Array.isArray(type.required)) required = [...(required ?? []), ...type.required];
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        Object.assign(properties, openDynamicProperties(writtenSchemaMap(value as Record<string, any>, holder, normalizedOpts)));
      }
    }
    // A member typed by an annotation of its own is the kind's, never the
    // merged map's.
    const typedOwn = Object.fromEntries(
      Object.entries((schema.properties ?? {}) as Record<string, any>)
        .filter(([, member]) => carriesOwnTyping(member))
        .map(([key, member]) => [key, resolveContextAnnotations(member, manifestItem, normalizedOpts)]),
    );
    return {
      ...schema,
      properties: { ...(schema.properties ?? {}), ...properties, ...typedOwn },
      ...(required ? { required } : {}),
      additionalProperties: false,
    };
  }

  // A PARAMETER LIST as a scope: one binding per entry, named by the entry and
  // typed from its schema. Read from the resource ROOT rather than the per-scope
  // item, for the reason `x-telo-bindings-from` is — a parameter list is a
  // property of the declaration, not of whichever array item an expression sits
  // in. The node is CLOSED, so a typo below a parameter is `CEL_UNKNOWN_FIELD`
  // rather than an untyped read.
  const parametersFrom = schema[PARAMETERS_FROM_ANNOTATION] as string | undefined;
  if (parametersFrom) {
    const declared = navigatePath(manifestRoot, parametersFrom.split("/"));
    const record = argumentRecordSchema(readParams({ params: declared }), (node) => {
      const root = resolveTypeFieldToSchema(node, declarations ?? NO_DECLARATIONS, manifestRoot) ?? node;
      const schemaForId = shapes ?? defs?.schemaForId?.bind(defs);
      return schemaForId ? inlineNamedShapes(root, schemaForId) : root;
    });
    return {
      ...schema,
      properties: { ...(schema.properties ?? {}), ...record.properties },
      ...(record.$defs ? { $defs: { ...(schema.$defs ?? {}), ...record.$defs } } : {}),
      additionalProperties: false,
    };
  }

  // Element typing: derive a variable's schema from the element type of a sibling
  // collection expression (e.g. `item` from `collection`). Resolves only when the
  // collection is a member-access chain into the resource's typed `inputs` contract
  // (the common, statically-knowable case); list literals, comprehensions, and
  // untyped sources fall back to `dyn` so a wrong element type is never invented.
  const elementFrom = schema["x-telo-context-element-from"] as string | undefined;
  if (elementFrom) {
    const items = elementOfCollection(resolveCollectionSchema(manifestRoot, elementFrom, declarations));
    return items ?? {};
  }

  // The collection itself, as opposed to its element. Typed from whatever the
  // sibling resolves to, so an array binding keeps the precision it has today
  // instead of degrading to `dyn` now that the slot admits more than one shape.
  // A `live` collection never reaches here — the property is dropped before
  // recursion, so the name is simply not in scope.
  const collectionFrom = schema["x-telo-context-collection-from"] as string | undefined;
  if (collectionFrom) {
    return resolveCollectionSchema(manifestRoot, collectionFrom, declarations) ?? {};
  }

  // Typed by the enclosing property map, from its siblings. Reached directly it
  // has none to read, so it is untyped.
  if (typeof schema[ELEMENT_FROM_ITEM] === "string") return {};

  // Typed by the scope rule from each referrer's scope (`cel-scope.ts`); with no
  // referrer it is what it declares itself.
  if (schema[CONTEXT_FROM_REFERRER] !== undefined) return fromReferrerOwnKeywords(schema);

  // Typed by the scope rule from the template its holder holds (`cel-scope.ts`);
  // reached directly it has none, so it is an open map of strings.
  if (schema[CONTEXT_FROM_PATH_TEMPLATE] !== undefined) return pathTemplateParams(schema, undefined);

  const fromRoot = schema["x-telo-context-from-root"] as string | undefined;
  const fromRefKindRaw = schema["x-telo-context-from-ref-kind"] as
    | string
    | string[]
    | undefined;
  const fromRefKinds = fromRefKindRaw == null
    ? []
    : Array.isArray(fromRefKindRaw)
      ? fromRefKindRaw
      : [fromRefKindRaw];
  if (fromRoot || fromRefKinds.length > 0) {
    if (fromRoot) {
      const navigated = navigatePath(manifestRoot, fromRoot.split("/")) as
        | Record<string, any>
        | undefined;
      if (navigated && typeof navigated === "object" && !Array.isArray(navigated)) {
        // A `telo#Type` slot resolves to the schema it names — the inline
        // `{ kind, schema }` wrapper, a `!ref` to a named type, or a bare name —
        // so the variable is typed by the CONTRACT rather than by the wrapper
        // around it. A raw JSON Schema resolves to itself, and a plain property
        // map (a transport scope) resolves to nothing and is used verbatim.
        const resolved = resolveTypeFieldToSchema(navigated, declarations ?? NO_DECLARATIONS, manifestRoot) ?? navigated;
        // A ref slot inside it holds a live instance at runtime, which the
        // kernel substitutes with that resource's published reading before
        // evaluating (`celSelfView`). Type it the same way, or `self.<ref>` is
        // the annotation node — a shape nothing can be read off.
        return keepDeclaredNullability(
          schema,
          defs
            ? (withRefSlotsAsReadings(resolved, {
                resolve: (kind) => defs.resolve(kind),
                resolveKind: (kind) => aliases?.resolveKind(kind),
                ...(defs.effectiveKindOf ? { effectiveKindOf: (d: any) => defs.effectiveKindOf!(d) } : {}),
              }) as Record<string, any>)
            : resolved,
        );
      }
    }
    if (defs) {
      // The kind is read off THIS document, so it is spelled in the alias scope
      // of the module that declared it — a library's dispatch target is written
      // through an import the consumer has no reason to have.
      const scope = moduleAliasScope(
        (manifestRoot as { metadata?: { module?: unknown } }).metadata,
        aliases,
        aliasesByModule,
      );
      for (const fromRefKind of fromRefKinds) {
        const hashIdx = fromRefKind.indexOf("#");
        if (hashIdx <= 0) continue;
        const refPath = fromRefKind.slice(0, hashIdx);
        const field = fromRefKind.slice(hashIdx + 1);
        const target = kindAtPath(manifestRoot, refPath);
        if (!target) continue;
        // The entry's own field first — a per-instance narrowing (`outputType:`
        // on the entry) is what the kernel binds — then the kind's.
        const own = target.entry?.[field];
        const ownResolved =
          own !== undefined ? resolveTypeFieldToSchema(own, declarations ?? NO_DECLARATIONS, manifestRoot) : undefined;
        if (ownResolved && typeof ownResolved === "object") return keepDeclaredNullability(schema, ownResolved);
        const canonical = scope?.resolveKind(target.kind) ?? target.kind;
        const def = defs.resolve(canonical) ?? defs.resolve(target.kind);
        const typeField = def ? (def as Record<string, unknown>)[field] : undefined;
        const resolved = resolveTypeFieldToSchema(typeField, declarations ?? NO_DECLARATIONS);
        if (resolved && typeof resolved === "object") {
          return keepDeclaredNullability(schema, resolved);
        }
      }
    }
    // The root path holds nothing: the node keeps the schema keywords it
    // declares itself, so a kind can say what the variable is when the field is
    // left out. One declaring none is untyped (`dyn`), so an unresolved type
    // never produces a false-positive CEL diagnostic; an open object would
    // still type as `map` and refuse `acc + x`.
    if (fromRoot && navigatePath(manifestRoot, fromRoot.split("/")) == null) {
      const {
        "x-telo-context-from-root": _fromRoot,
        "x-telo-context-from-ref-kind": _fromRefKind,
        ...own
      } = schema;
      return own;
    }
    return {};
  }

  if (schema[CONTEXT_REF_FROM] !== undefined && declarations) {
    const site: RefFromSite = { manifestRoot, sitePath, declarations, referenceHost, shapes: shapes ?? defs?.schemaForId?.bind(defs) };
    const { [CONTEXT_WITHHELD]: _withheld, ...unwithheld } = schema;
    // Ordered alternatives: the first that names something types the node, and
    // no later one is read.
    for (const segments of refFromPaths(schema[CONTEXT_REF_FROM]) ?? []) {
      const reading = readRefFromPath(segments, contextHolder, site);
      if (reading.state === "nothing") continue;
      if (reading.ref) {
        const typed = refFromType(reading.ref, reading.subpath, site, defs, aliases);
        const tail = reading.state === "named" ? reading.tail : [];
        if (typed.schema && tail.length > 0) {
          // The tail reads what the prefix types alone; naming nothing there,
          // the node keeps what it declares itself.
          const reached = schemaAtTypePath(typed.schema, tail, site.shapes);
          return reached ? keepDeclaredNullability(schema, reached) : refFromOwnReading(unwithheld);
        }
        if (typed.schema) return keepDeclaredNullability(schema, typed.schema);
        if (reading.state === "named" && reading.fieldAbsent && !typed.held) return refFromOwnReading(unwithheld);
      }
      // Something no type can be read from: open, so an undeclared shape raises
      // no false error.
      return { ...unwithheld, additionalProperties: true };
    }
    // No alternative names anything: withheld where the node says so, else
    // what it declares itself.
    return withheldReason(schema) !== undefined ? withheldOnly(schema) : refFromOwnReading(schema);
  }

  if (schema.properties) {
    const props: Record<string, any> = {};
    // A node nothing beneath resolves is returned as it is: its identity is
    // what marks a document embedded whole (a step's result contract), so a
    // `#/…` pointer inside it still resolves against its own root.
    let changed = false;
    for (const [k, v] of Object.entries(schema.properties)) {
      // Withholding happens HERE rather than inside the child resolver, because
      // this is the only level that owns the property map — a child can return a
      // schema but cannot remove itself from one.
      if (collectionBindingWithheld(v as Record<string, any>, manifestRoot, declarations)) {
        changed = true;
        continue;
      }
      if (typeof (v as Record<string, any> | undefined)?.[ELEMENT_FROM_ITEM] === "string") {
        // Typed from the chain at another site, which only the scope rule can
        // type (`cel-scope.ts`); untyped until it does.
        props[k] = {};
        changed = true;
        continue;
      }
      props[k] = resolveContextAnnotations(v as Record<string, any>, manifestItem, normalizedOpts);
      if (props[k] !== v) changed = true;
    }
    return changed ? { ...schema, properties: props } : schema;
  }

  return schema;
}

/** Whether a context node is typed by an annotation of its own. */
function carriesOwnTyping(node: unknown): boolean {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  return CONTEXT_FROM_REFERRER in node || TYPING_ANNOTATIONS.some((key) => key in node);
}

/** True when a binding node declares that its value may be null — `type` naming
 *  `null` (alone or in a list) or `nullable: true`. */
function declaresNull(node: Record<string, any>): boolean {
  const type = node.type;
  return type === "null" || (Array.isArray(type) && type.includes("null")) || node.nullable === true;
}

/**
 * The schema a binding is REPLACED with, still admitting the null its own node
 * declares. The replacing annotations (`x-telo-context-ref-from`,
 * `-from-root`, `-from-ref-kind`) say what the value is when there is one; the
 * node says whether there may be none, and dropping that let an unguarded member
 * read through a null value pass. Written as a `type` list, the form the
 * nullable-access check reads; a resolved schema declaring no `type` takes the
 * node's own non-null types, which say what kind of value it is.
 */
function keepDeclaredNullability(
  node: Record<string, any>,
  resolved: Record<string, any>,
): Record<string, any> {
  if (!declaresNull(node) || declaresNull(resolved)) return resolved;
  const own = resolved.type ?? (Array.isArray(node.type) ? node.type.filter((t: unknown) => t !== "null") : node.type);
  const types = own === undefined ? [] : Array.isArray(own) ? own : [own];
  return types.length === 0 ? { ...resolved, nullable: true } : { ...resolved, type: [...types, "null"] };
}

const foldedShapes = new WeakMap<DeclarationRequests, (declaration: Record<string, any>) => Record<string, any>>();

/** A named shape with its `extends` parents folded into its `schema`, as a
 *  read across a reference sees it; any other declaration as written. */
function foldedShape(requests: DeclarationRequests): (declaration: Record<string, any>) => Record<string, any> {
  let read = foldedShapes.get(requests);
  if (!read) foldedShapes.set(requests, (read = namedShapeReading(requests)));
  return read;
}

/**
 * The declaration a reference written in `holder` names, resolved in the module
 * that wrote it: a `!ref <Alias>.<name>` names another module's declaration,
 * whose written kind the canonical kind on the reference does not match.
 */
function crossedDeclaration(
  ref: Record<string, any>,
  holder: Record<string, any>,
  host: ValueSchemaHost | undefined,
): Record<string, any> | undefined {
  const lookup = host?.scope.resolveManifest(ref, holder);
  return lookup && "manifest" in lookup ? lookup.manifest : undefined;
}

/**
 * The schema an `x-telo-context-ref-from` subpath reaches in `refManifest`, the
 * declaration its reference names. A segment after one of a declaration's
 * reference slots continues in the declaration that slot names, resolved in the
 * module that wrote it, to any depth (`collection/model`); the type field the
 * walk ends on is the shape it names, `extends` folded. A walk reaching several
 * types, or none, types nothing.
 */
function refFromSchema(
  refManifest: Record<string, any>,
  segments: readonly string[],
  declarations: DeclarationRequests,
  host: ValueSchemaHost | undefined,
): Record<string, any> | undefined {
  // One segment crosses nothing: it is a field of the referenced declaration.
  if (!host || segments.length === 1) {
    const resolved = resolveTypeFieldToSchema(navigatePath(refManifest, [...segments]), declarations, refManifest);
    return resolved && typeof resolved === "object" ? resolved : undefined;
  }
  const schemas: Record<string, any>[] = [];
  for (const { value, holder, typeTail } of declarationValuesAt(refManifest, segments, host.scope)) {
    const declared = host.typeSchemaOf(value, holder) ?? resolveTypeFieldToSchema(value, declarations, holder);
    const schema =
      declared && typeof declared === "object" && typeTail?.length
        ? schemaAtTypePath(declared, typeTail, host.shapes ?? declarations.shapes)
        : declared;
    if (schema && typeof schema === "object" && !schemas.includes(schema)) schemas.push(schema);
  }
  return schemas.length === 1 ? schemas[0] : undefined;
}

/**
 * What an `x-telo-context-from: "<path>"` annotation reaches: the values the
 * path names from the context holder, each with the declaration holding it,
 * its path there and whether it sits at a reference site — the one reader the
 * typing and the go-to-declaration site both call. With the holder's place and
 * a crossing host it is walked from the declaration root through the holder's
 * concrete path, a segment after a reference site continuing in the declaration
 * that site names, resolved in the module that wrote it; without them the path
 * is read on the holder alone, as data.
 */
export function readContextFrom(
  annotation: string,
  contextHolder: Record<string, any>,
  opts: Pick<ContextResolveOpts, "contextHolderAt" | "referenceHost">,
): { readonly values: readonly DeclarationValue[]; readonly unresolved: boolean } {
  const segments = annotation.split("/");
  const { contextHolderAt: place, referenceHost: host } = opts;
  if (place && host) {
    const prefix = place.path.match(/[^.[\]]+/g) ?? [];
    return readDeclarationValuesAt(place.root, [...prefix, ...segments], host.scope);
  }
  const value = navigatePath(contextHolder, segments);
  return {
    values: value === undefined ? [] : [{ value, holder: contextHolder, atReference: false, at: segments.join(".") }],
    unresolved: false,
  };
}

/**
 * Extracts the concrete manifest array item for a given expression path + scope.
 * e.g. exprPath="routes[0].inputs.q", scope="$.routes[*].inputs" → manifest.routes[0]
 *
 * The item is the node at the LAST index a `[*]` of the scope matched — the
 * per-scope item `x-telo-context-from` navigates from. A scope with no `[*]`
 * names the whole document.
 */
export function getManifestItem(
  exprPath: string,
  scope: string,
  manifest: Record<string, any>,
): Record<string, any> {
  const match = scopeMatchOf(exprPath, scope);
  if (!match || match.itemEnd === 0) return manifest;
  return (
    (navigateConcretePath(manifest, match.prefix.slice(0, match.itemEnd)) as
      | Record<string, any>
      | undefined) ?? manifest
  );
}

/** Where an `x-telo-context-ref-from` path is read: the declaration and site of
 *  the expression, and how references and named shapes are followed. */
export interface RefFromSite {
  readonly manifestRoot: Record<string, any>;
  readonly sitePath: string | undefined;
  readonly declarations: DeclarationRequests;
  readonly referenceHost: ValueSchemaHost | undefined;
  readonly shapes: NamedShapeLookup | undefined;
}

/**
 * What one `x-telo-context-ref-from` path reaches from `holder`, the object
 * holding the region: NOTHING where a segment before its last crossed slot holds
 * nothing; UNKNOWN where a crossing cannot be followed here — a computed value,
 * a declaration outside the analysis, a library's kind-only input; NAMED where
 * every segment through the last slot holds a value, with the last declaration
 * reached, the field read there and whether it is absent. `ref` and `subpath`
 * are the first slot's reference and what follows it, wherever the walk got
 * that far.
 */
export type RefFromReading =
  | { readonly state: "nothing" }
  | { readonly state: "unknown"; readonly ref?: Record<string, any>; readonly subpath: readonly string[] }
  | {
      readonly state: "named";
      readonly ref: Record<string, any>;
      readonly subpath: readonly string[];
      readonly declaration: Record<string, any>;
      readonly field: readonly string[];
      readonly fieldAbsent: boolean;
      /** The segments written after the type field the walk landed on, read
       *  through that type (`type-path.ts`); empty for a path ending there. */
      readonly tail: readonly string[];
    };

const NAMES_NOTHING: RefFromReading = { state: "nothing" };

const holdsNothing = (value: unknown): boolean => value === undefined || value === null;

const isContainer = (value: unknown): value is Record<string, any> => !!value && typeof value === "object";

/** A reference at a slot: resolved, or the `!ref` the loader wrote, as a set
 *  read before resolution (the editor's) still holds it. */
const isReference = (value: unknown): value is Record<string, any> => isResolvedReference(value) || isRefSentinel(value);

/**
 * The one reader of an `x-telo-context-ref-from` path: read as data from
 * `holder` to the first reference slot, then across each slot into the
 * declaration it names — the first in the scope of the expression (a scope
 * member innermost out, the module, then a reference into another module),
 * every later one in the module that wrote it. Which absent segment sits before
 * a crossed slot is the kind's schema; beyond the first crossing that needs the
 * reference host.
 */
export function readRefFromPath(
  segments: readonly string[],
  holder: Record<string, any>,
  site: RefFromSite,
): RefFromReading {
  let value: unknown = holder;
  for (let i = 0; i < segments.length - 1; i++) {
    if (isDynamicNode(value) || !isContainer(value)) return { state: "unknown", subpath: [] };
    const next = value[segments[i]!];
    if (holdsNothing(next)) return NAMES_NOTHING;
    if (isReference(next)) return readPastFirstSlot(next, segments.slice(i + 1), site);
    value = next;
  }
  // The path crosses no slot (refused at the kind): it names nothing.
  return NAMES_NOTHING;
}

function readPastFirstSlot(
  ref: Record<string, any>,
  subpath: readonly string[],
  site: RefFromSite,
): RefFromReading {
  const unknown: RefFromReading = { state: "unknown", ref, subpath };
  const first = firstDeclarationOf(ref, site);
  if (!first || isInjectedDeclaration(first as ResourceManifest)) return unknown;
  const host = site.referenceHost;
  let declaration = first;
  let trail: ProjectionTrail | undefined;
  let start = 0;
  let value: unknown = first;
  for (let j = 0; j < subpath.length; j++) {
    if (isDynamicNode(value) || !isContainer(value)) return unknown;
    const next = value[subpath[j]!];
    const field = subpath.slice(start);
    if (j === subpath.length - 1) {
      return { state: "named", ref, subpath, declaration, field, fieldAbsent: holdsNothing(next), tail: [] };
    }
    // A contract field of the declaration reached is a type field: what follows
    // is read through the contract it resolves to.
    if (j === start && isContractField(subpath[j]!)) {
      return typeFieldReading(ref, subpath, j, declaration, start, holdsNothing(next));
    }
    if (holdsNothing(next)) {
      const kindSchema = host ? kindSchemaOf(declaration, host) : undefined;
      if (!kindSchema) return unknown;
      return crossesSlotFrom(kindSchema, field, j - start, site.shapes)
        ? NAMES_NOTHING
        : { state: "named", ref, subpath, declaration, field, fieldAbsent: true, tail: [] };
    }
    if (isReference(next)) {
      const found = host?.scope.resolveManifest(next, declaration, trail);
      if (!found || !("manifest" in found) || isInjectedDeclaration(found.manifest as ResourceManifest)) return unknown;
      // A reference to a type is a type field: what follows is read through it.
      if (host && namesType(found.manifest, host)) {
        return typeFieldReading(ref, subpath, j, declaration, start, false);
      }
      declaration = found.manifest;
      trail = found.trail;
      start = j + 1;
      value = declaration;
      continue;
    }
    if (isDynamicNode(next)) return unknown;
    value = next;
  }
  return unknown;
}

const isContractField = (key: string): boolean => key === "inputType" || key === "outputType";

/** The reading of a path landing on a type field at `subpath[j]`: the field
 *  named as a path ending there would name it, and the rest as its type tail. */
function typeFieldReading(
  ref: Record<string, any>,
  subpath: readonly string[],
  j: number,
  declaration: Record<string, any>,
  start: number,
  fieldAbsent: boolean,
): RefFromReading {
  return {
    state: "named",
    ref,
    subpath: subpath.slice(0, j + 1),
    declaration,
    field: subpath.slice(start, j + 1),
    fieldAbsent,
    tail: subpath.slice(j + 1),
  };
}

/** Whether `declaration` is a named shape: its kind's role, read
 *  along `extends`, is `Telo.Type`. */
function namesType(declaration: Record<string, any>, host: ValueSchemaHost): boolean {
  if (typeof declaration.kind !== "string") return false;
  const resolve: DefResolver = (kind, from) =>
    host.scope.resolveDefinition(kind, from as Record<string, any> | undefined) as ResourceDefinition | undefined;
  const definition = resolve(declaration.kind, declaration as ResourceDefinition);
  return kindRole(definition, resolve) === "Telo.Type";
}

/** The declaration the first slot's reference names, read where the expression
 *  is written: in a region of a scope the resource declares, or in a scope
 *  member's own fields, the scope's members come first. */
function firstDeclarationOf(ref: Record<string, any>, site: RefFromSite): Record<string, any> | undefined {
  if (!isResolvedReference(ref)) return crossedDeclaration(ref, site.manifestRoot, site.referenceHost);
  if (ref.bound) return boundDeclaration(ref, site.declarations);
  const names = site.declarations.names;
  const member = names.scopeMember(ref.name, scopeReadAt(site.manifestRoot, site.sitePath));
  if (member) return member.kind === ref.kind ? (member as Record<string, any>) : undefined;
  return (
    (names.declarationsOf(ref.name).find((m) => m.kind === ref.kind) as Record<string, any> | undefined) ??
    crossedDeclaration(ref, site.manifestRoot, site.referenceHost)
  );
}

/** The declaration a bound reference names, among every declaration held. */
function boundDeclaration(ref: ReferenceName, declarations: DeclarationRequests): Record<string, any> | undefined {
  const lookup = referenceLookup(ref, undefined, () => undefined);
  if (lookup?.by !== "bound") return undefined;
  const names = declarations.names;
  return (lookup.within ? names.resolve(ref.name, lookup.module, lookup.within) : names.inModule(ref.name, lookup.module, lookup.importPath)) as
    | Record<string, any>
    | undefined;
}

/** The author-facing schema of `declaration`'s kind, inheritance resolved. */
function kindSchemaOf(declaration: Record<string, any>, host: ValueSchemaHost): Record<string, any> | undefined {
  if (typeof declaration.kind !== "string") return undefined;
  const definition = host.scope.resolveDefinition(declaration.kind, declaration);
  if (!definition) return undefined;
  const schema = host.scope.effectiveKind?.(definition)?.schema ?? definition.schema;
  return schema && typeof schema === "object" ? (schema as Record<string, any>) : undefined;
}

/**
 * The type the field at `subpath` past the first slot's reference reads, and
 * whether anything was found there to read one from: the declaration's own
 * field (through every later slot), then its kind's declaration, then — for one
 * segment — the instance's own value slot for it.
 */
function refFromType(
  ref: Record<string, any>,
  subpath: readonly string[],
  site: RefFromSite,
  defs: ContextResolveOpts["defs"],
  aliases: ContextResolveOpts["aliases"],
): { readonly schema?: Record<string, any>; readonly held: boolean } {
  const { declarations, referenceHost } = site;
  const segments = [...subpath];
  const refManifest = firstDeclarationOf(ref, site);
  // A contract read whole is the one the instance is bound to: every node its
  // `x-telo-value-schema-from` types, as the kernel binds it at `create()`.
  const boundContract = (schema: Record<string, any>): Record<string, any> =>
    refManifest && referenceHost && segments.length === 1 && isContractField(segments[0]!)
      ? (resolveContractValueSchemas(schema, refManifest, referenceHost) as Record<string, any>)
      : schema;
  let held = false;
  // A role that answers nothing is read as answering `null`.
  if (defs && segments[0] === "outputType") {
    const resolve = (kind: string) => defs.resolve(kind) as ResourceDefinition | undefined;
    const role = kindRole(resolve(aliases?.resolveKind(String(ref.kind)) ?? String(ref.kind)), resolve);
    if (role !== undefined && !answersCaller(entryPointOf(role))) return { schema: { type: "null" }, held: true };
  }
  // A path landing on a synthesizing node reads the schema it computes.
  const synthesized = refManifest && referenceHost ? synthesisOf(referenceHost).schemaAt(refManifest, segments) : undefined;
  if (synthesized) return { schema: synthesized, held: true };
  if (refManifest) {
    const folded = foldedShape(declarations)(refManifest);
    const resolved = refFromSchema(folded, segments, declarations, referenceHost);
    if (resolved) return { schema: boundContract(resolved), held: true };
    held = segments.length === 1 && navigatePath(folded, segments) !== undefined;
  }
  // The instance declares nothing, so fall back to its KIND's declaration —
  // the same layering `buildStepContextSchema` applies to `steps.<name>.result`,
  // so a kind with one fixed output shape (declared once on its Telo.Definition)
  // types the context, while a kind that exposes the field for per-instance
  // narrowing keeps winning above.
  if (defs) {
    const canonical = aliases?.resolveKind(String(ref.kind)) ?? String(ref.kind);
    const def = defs.resolve(canonical) as Record<string, unknown> | undefined;
    if (def) {
      const declared = navigatePath(def, segments);
      const resolved = resolveTypeFieldToSchema(declared as unknown, declarations);
      if (resolved && typeof resolved === "object") return { schema: boundContract(resolved), held: true };
      held ||= declared !== undefined;
      // Neither declares the contract: the instance's own value slot for it
      // (a sequence's `outputs:`) is what it produces.
      if (segments.length === 1) {
        const derived = valueDerivedContract(
          refManifest,
          (defs.effectiveSchemaOf?.(def) ?? def.schema) as Record<string, any> | undefined,
          segments[0]!,
        );
        if (derived) return { schema: derived, held: true };
      }
    }
  }
  return { held };
}

/** `node` without its `x-telo-context-ref-from`. */
function withoutRefFrom(node: Record<string, any>): Record<string, any> {
  const { [CONTEXT_REF_FROM]: _refFrom, ...own } = node;
  return own;
}

/** What a node typed by `x-telo-context-ref-from` is where its path holds
 *  nothing: the keywords it declares itself, or — declaring none — open, so an
 *  undeclared shape raises no false error. */
function refFromOwnReading(node: Record<string, any>): Record<string, any> {
  const own = withoutRefFrom(node);
  const declaresType = X_TELO_TYPE in own || TYPE_CONSTRAINING_KEYWORDS.some((keyword) => keyword in own);
  return declaresType ? own : { ...node, additionalProperties: true };
}

/**
 * The object HOLDING the field an `x-telo-context` scope names: the array item
 * for `$.routes[*].returns`, the nested object for `$.approver.result`, the
 * manifest for a root field. It is where `x-telo-context-ref-from` reads its
 * sibling reference, so a context declared inside a plain nested object is
 * typed like one declared on an array item.
 */
export function getContextHolder(
  exprPath: string,
  scope: string,
  manifest: Record<string, any>,
): Record<string, any> {
  const path = getContextHolderPath(exprPath, scope);
  if (path === undefined) return manifest;
  const holder = navigateConcretePath(manifest, path);
  return holder && typeof holder === "object" && !Array.isArray(holder)
    ? (holder as Record<string, any>)
    : manifest;
}

/** The concrete path of {@link getContextHolder}'s holder (`""` the manifest),
 *  or undefined where the scope does not cover `exprPath`. */
export function getContextHolderPath(exprPath: string, scope: string): string | undefined {
  const match = scopeMatchOf(exprPath, scope);
  if (!match) return undefined;
  const tail = match.prefix.slice(match.itemEnd);
  const cut = tail.lastIndexOf(".");
  return match.prefix.slice(0, cut > 0 ? match.itemEnd + cut : match.itemEnd);
}

/** Walk a concrete dotted path with `[N]` indices (`resources[4].routes[2]`). */
export function navigateConcretePath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const segment of path.match(/[^.[\]]+/g) ?? []) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[segment];
  }
  return cur;
}

function navigatePath(obj: unknown, segments: string[]): unknown {
  let cur = obj;
  for (const seg of segments) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** The kind an `x-telo-context-from-ref-kind` path names: a field holding a
 *  kind NAME (`targetKind`), or a definition's dispatch slot holding a `!ref`
 *  to a `resources:` entry, which carries the kind — and, where it narrows
 *  one, the contract field itself. */
export function kindAtPath(
  manifestRoot: Record<string, any>,
  refPath: string,
): { kind: string; entry?: Record<string, any> } | undefined {
  const segments = refPath.split("/");
  const value = navigatePath(manifestRoot, segments);
  if (typeof value === "string") return value.length > 0 ? { kind: value } : undefined;
  // The dispatch-slot reading is a fact about ONE built-in document, not about
  // the annotation: `resources:` is a `Telo.Definition`'s entry list. The
  // annotation itself is generic vocabulary any kind may declare, and without
  // this gate a third-party kind whose own `resources:` array means something
  // else would have a slot silently resolved against it — a wrong answer with
  // nothing reporting it, which is worse than no answer.
  if (segments.length !== 1 || manifestRoot.kind !== "Telo.Definition") return undefined;
  const dispatch = dispatchTargetOf(manifestRoot, segments[0]!);
  return dispatch ? { kind: dispatch.kind, entry: dispatch.entry } : undefined;
}

/**
 * Every `x-telo-context` region a schema declares, as `{ scope, schema }` pairs
 * in the analyzer's scope grammar, reached through the walk the eval-path reader
 * makes — local references, named shapes (`shapes`), map values and recursion
 * included.
 *
 * Sorted by scope specificity (longer scope first), the order a caller reading
 * only the most specific region relies on; a nested region ADDS to every
 * enclosing one, which {@link contextChainAt} assembles.
 */
export function extractContextsFromSchema(
  schema: Record<string, any>,
  shapes: NamedShapeLookup,
  path = "$",
): Array<{ scope: string; schema: Record<string, any> }> {
  return contextRegionsOf(schema, shapes, path).sort((a, b) => b.scope.length - a.scope.length);
}

export { contextChainAt, type MatchedContext } from "./eval-paths.js";

/** What `x-telo-context` reads: what the annotations of each of its bindings
 *  read, at any depth, and those on what it says of every other root. */
export const contextReads: ReadReporter = ({ value, delegate }) => {
  const out: ReadPlace[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    out.push(...delegate(node as Record<string, any>));
    const properties = (node as { properties?: unknown }).properties;
    if (properties && typeof properties === "object") for (const child of Object.values(properties)) visit(child);
  };
  visit(value);
  const undeclared = undeclaredRootsOf(value);
  if (undeclared) out.push(...delegate(undeclared.node));
  return out;
};

const contextFromTargetReads = new Map<string, ReferentReads>();

/** What `x-telo-context-from` reads in each declaration its path crosses into:
 *  every run of its segments, wherever along it the next reference stands. */
function contextFromCrossedReads(path: string): ReferentReads {
  let reads = contextFromTargetReads.get(path);
  if (reads) return reads;
  const segments = path.split("/");
  const runs: ReferentPlace[] = [];
  for (let from = 1; from < segments.length; from++) {
    for (let to = from + 1; to <= segments.length; to++) {
      runs.push({ kind: "reference", keys: placeAt([], `/${segments.slice(from, to).join("/")}`), transitive: false, reads: READS_IDENTITY });
    }
  }
  reads = () => runs;
  contextFromTargetReads.set(path, reads);
  return reads;
}

/** What `x-telo-context-from` reads: the place it navigates from the object
 *  holding the region — a property map, or a type field naming a shape, which a
 *  type reads by its identity, a named shape whole — and, for a path of several
 *  segments, each reference on the way and, transitively, the places the rest
 *  of the path names in each declaration crossed. */
export const contextFromReads: ReadReporter = ({ value, at }) => {
  if (typeof value !== "string") return [];
  const holder = enclosingKeys(at);
  const keys = fieldPlace(holder, value);
  if (!keys) return [];
  const out: ReadPlace[] = [{ kind: "reference", keys, transitive: false, reads: READS_IDENTITY }];
  const segments = value.split("/");
  for (let end = 1; end < segments.length; end++) {
    const prefix = fieldPlace(holder, segments.slice(0, end).join("/"));
    if (prefix) out.push({ kind: "reference", keys: prefix, transitive: true, reads: contextFromCrossedReads(value) });
  }
  return out;
};

/** What `x-telo-context-from-root` reads: the place it navigates from the
 *  resource's root — a type there by its identity, a named shape whole. */
export const contextFromRootReads: ReadReporter = ({ value }) => {
  const keys = fieldPlace([], value);
  return keys ? [{ kind: "reference", keys, transitive: false, reads: READS_IDENTITY }] : [];
};

/** What `x-telo-context-parameters-from` reads: the parameter list on the
 *  resource. */
export const contextParametersFromReads: ReadReporter = contextFromRootReads;

/** What `x-telo-context-from-ref-kind` reads: each place naming the kind or
 *  the body entry whose contract types the node — the entry is the
 *  definition's own, so a declaration named there by its identity. */
export const contextFromRefKindReads: ReadReporter = ({ value }) => {
  const out: ReadPlace[] = [];
  for (const entry of Array.isArray(value) ? value : [value]) {
    if (typeof entry !== "string" || entry.indexOf("#") <= 0) continue;
    const keys = fieldPlace([], entry.slice(0, entry.indexOf("#")));
    if (keys) out.push({ kind: "reference", keys, transitive: false, reads: READS_IDENTITY });
  }
  return out;
};

const refFromTargetReads = new Map<string, ReferentReads>();

/** What `x-telo-context-ref-from` reads in the declaration its reference names.
 *  A single field: that field, a type there by its identity, and the value slot
 *  its kind derives that field from. A subpath that may cross references: in
 *  every declaration it crosses into, each run of its segments — wherever along
 *  it the next reference stands. */
function refFromReads(subpath: string): ReferentReads {
  let reads = refFromTargetReads.get(subpath);
  if (reads) return reads;
  const segments = subpath.split("/");
  if (segments.length > 1) {
    const runs: ReferentPlace[] = [];
    for (let from = 0; from < segments.length; from++) {
      for (let to = from + 1; to <= segments.length; to++) {
        runs.push({ kind: "value", keys: placeAt([], `/${segments.slice(from, to).join("/")}`) });
      }
    }
    reads = () => runs;
  } else {
    const field = placeAt([], `/${subpath}`);
    reads = (referent) => {
      const slot = valueDerivedSlot(referent.schema, segments[0]!);
      return [
        { kind: "reference", keys: field, transitive: false, reads: READS_IDENTITY },
        ...(slot ? [{ kind: "value" as const, keys: slot }] : []),
      ];
    };
  }
  refFromTargetReads.set(subpath, reads);
  return reads;
}

/** What `x-telo-context-ref-from` reads, for each alternative: the object
 *  holding the region along the path to its first reference, wherever along it
 *  that reference stands, and in the declaration it names — and, for a subpath
 *  of several segments, onward in each one a reference on the way names — the
 *  places the binding is typed from. */
export const contextRefFromReads: ReadReporter = ({ value, at }) => {
  const holder = enclosingKeys(at);
  const out: ReadPlace[] = [];
  for (const segments of refFromPaths(value) ?? []) {
    for (let end = 1; end < segments.length; end++) {
      const keys = fieldPlace(holder, segments.slice(0, end).join("/"));
      const subpath = segments.slice(end).join("/");
      if (keys) out.push({ kind: "reference", keys, transitive: subpath.includes("/"), reads: refFromReads(subpath) });
    }
  }
  return out;
};

/** What `x-telo-context-element-from` / `-collection-from` read: the sibling
 *  collection on the resource, and the input contract a chain in it reads — a
 *  type there by its identity, a named shape whole. */
export const contextCollectionReads: ReadReporter = ({ value }) => {
  const keys = fieldPlace([], value);
  return keys
    ? [
        { kind: "value", keys },
        { kind: "reference", keys: ["inputType"], transitive: false, reads: READS_IDENTITY },
      ]
    : [];
};
