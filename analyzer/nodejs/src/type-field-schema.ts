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
import { referenceGroups } from "./schema-reference.js";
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

/** A shape a value of a type field names or holds, before its `extends` is read. */
interface NamedShape {
  /** What tells it from every other: the declaration named, or this value where none is. */
  readonly identity: object;
  readonly schema: Record<string, any>;
  /** What writes its `extends`, read once per shape; none for one that has none. */
  readonly written?: { readonly extends?: unknown };
}

/**
 * The schema a type field holds or names, its `extends` parents folded in as the
 * runtime `type` controller folds them ({@link extendingFold}):
 * - a string: the named type of that name;
 * - a reference, or a canonical `$ref`: the shape it names;
 * - an object with `kind` + `schema`: an inline type declaration;
 * - an object with `type` or `properties`: a raw JSON Schema, as it is.
 *
 * `reader` is the declaration the field is written in: a name written in a scope
 * member reads its scope first, where a member shadows a module-level type of the
 * same name.
 */
export function resolveTypeFieldToSchema(
  value: unknown,
  declarations: DeclarationRequests,
  reader?: Record<string, any>,
): Record<string, any> | undefined {
  const shape = namedShapeOf(value, declarations, reader);
  if (!shape?.written?.extends) return shape?.schema;
  return extendingFold<NamedShape>({
    identityOf: (at) => at.identity,
    parentsOf: (at) =>
      writtenParents(at.written?.extends).flatMap((parent) => namedShapeOf(parent, declarations, reader) ?? []),
    schemaOf: (at) => at.schema,
  })(shape);
}

function namedShapeOf(
  value: unknown,
  declarations: DeclarationRequests,
  reader: Record<string, any> | undefined,
): NamedShape | undefined {
  if (!value) return undefined;
  const declared = (declaration: Record<string, any> | undefined): NamedShape | undefined => {
    if (!declaration || !isTypeKind(declaration.kind, declarations)) return undefined;
    const schema = declaredShapeOf(declaration, declarations);
    return schema && { identity: declaration, schema, written: declaration };
  };
  const firstDeclared = (candidates: readonly Record<string, any>[]): NamedShape | undefined => {
    for (const candidate of candidates) {
      const shape = declared(candidate);
      if (shape) return shape;
    }
    return undefined;
  };
  const held = (schema: Record<string, any>, written?: Record<string, any>): NamedShape => ({ identity: {}, schema, written });

  const names = declarations.names;
  const byName = (name: string): NamedShape | undefined => {
    const member = names.scopeMember(name, scopeReadAt(reader));
    return member ? declared(member) : firstDeclared(names.declarationsOf(name));
  };
  if (typeof value === "string") return byName(value);
  if (typeof value !== "object") return undefined;

  const obj = value as Record<string, any>;
  // A reference written in a scope member names its scope's member first,
  // whatever module-level id the canonical pass stamped beside it.
  const written = isResolvedReference(value) ? value : undefined;
  if (written?.bound) return declared(boundDeclaration(written, declarations));
  if (
    written &&
    (written.alias === undefined || written.alias === "Self") &&
    names.scopeMember(written.name, scopeReadAt(reader))
  ) {
    return byName(written.name);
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
    const owned = firstDeclared(
      names
        .declarationsOf(canonical.typeName)
        .filter((m) => (m.metadata as { module?: unknown }).module === canonical.moduleName),
    );
    if (owned) return owned;
    // A shape no declaration of the set carries — one an analysis extracted
    // from a library's export — answered by the host holding its shapes. A
    // module this analysis holds nothing of answers nothing: the id names a
    // shape it cannot see, never one of the same name in another module.
    const registered = declarations.shapes?.(obj.$ref);
    return registered && held(registered);
  }
  // Inline type resource: { kind: "Telo.JsonSchema", schema: {...} }
  if (obj.schema && typeof obj.schema === "object") return held(obj.schema as Record<string, any>, obj);
  // Raw JSON Schema (has type or properties, or names a value type — a
  // stream's contract is `{ x-telo-type: { name: Telo.Stream, of } }` alone)
  if (obj.type || obj.properties || obj[X_TELO_TYPE] !== undefined) return held(obj);
  // Named type reference resolved from a `!ref` → { kind, name }. Reached only
  // where the canonical rewrite could not run (a scope whose aliases are not in
  // hand); resolves by bare name, as it always has.
  return isResolvedReference(obj) ? byName(obj.name) : undefined;
}

/** What a fold of `extends` reads of the shapes it folds. */
export interface ExtendingShapes<S> {
  /** What tells one shape from another: its declaration, never a spelling it is
   *  reached by, since one shape may be named in several. */
  identityOf(shape: S): unknown;
  /** Its `extends` parents that resolve, in written order. Read once per shape. */
  parentsOf(shape: S): readonly S[];
  /** Its own schema, read when a fold reaches it; undefined adds nothing. */
  schemaOf(shape: S): Record<string, any> | undefined;
}

/**
 * The folded schema of each shape asked for — its own schema itself when it
 * extends nothing. A shape is merged over what each of its parents folds to, in
 * written order, as the kernel's type controller merges them, so static analysis
 * and a run never disagree on what a type holds. A shape several ways lead to
 * enters once per way.
 *
 * The shapes of an `extends` cycle each hold what every one of them declares or
 * inherits, so one of them is a single merge over a walk from it, its last
 * written parent first: each shape of the cycle enters it once, as its own schema,
 * and a parent outside the cycle as what it folds to. Where two declare one member
 * or keyword the shape met first wins, the shape itself before any. So an answer is
 * the same whichever is read first, and reads each shape and each `extends` entry
 * it leads to once; reading each shape of a cycle walks the cycle once per shape.
 * What it merges is its size: shapes each adding members are as many answers, each
 * holding all it inherits.
 *
 * One fold answers a shape with one object, however often it is asked and wherever
 * it is a parent: a reader never writes into it.
 */
export function extendingFold<S>(shapes: ExtendingShapes<S>): (shape: S) => Record<string, any> | undefined {
  const { identityOf, schemaOf } = shapes;
  const parents = new Map<unknown, readonly S[]>();
  /** Two shapes are of one group exactly when each extends the other, at any distance. */
  const groups = new Map<unknown, number>();
  const folded = new Map<unknown, Record<string, any> | undefined>();

  const parentsOf = (shape: S): readonly S[] => {
    const identity = identityOf(shape);
    let known = parents.get(identity);
    if (!known) parents.set(identity, (known = shapes.parentsOf(shape)));
    return known;
  };
  /** Groups `start` and every shape it extends. */
  const group = (start: S): void => {
    if (groups.has(identityOf(start))) return;
    const numbered = groups.size;
    // A shape grouped already extends none that is not.
    const reached = referenceGroups(start, identityOf, (at) => parentsOf(at).filter((parent) => !groups.has(identityOf(parent))));
    for (const [identity, at] of reached) groups.set(identity, numbered + at);
  };
  const sameGroup = (a: S, b: S): boolean => groups.get(identityOf(a)) === groups.get(identityOf(b));
  /** The shapes the fold of `shape` is merged over, the last winning. */
  const mergedOver = (shape: S): readonly S[] => {
    if (!parentsOf(shape).some((parent) => sameGroup(parent, shape))) return parentsOf(shape);
    const met = new Set([identityOf(shape)]);
    const over: S[] = [];
    const queue = [...parentsOf(shape)];
    while (queue.length > 0) {
      const at = queue.pop()!;
      if (met.has(identityOf(at))) continue;
      met.add(identityOf(at));
      over.push(at);
      if (sameGroup(at, shape)) for (const parent of parentsOf(at)) queue.push(parent);
    }
    return over.reverse();
  };

  return (start) => {
    group(start);
    const open: { shape: S; over?: readonly S[] }[] = [{ shape: start }];
    for (let at = open.at(-1); at; at = open.at(-1)) {
      const { shape } = at;
      if (folded.has(identityOf(shape))) {
        open.pop();
        continue;
      }
      const over = (at.over ??= mergedOver(shape));
      const unread = over.filter((other) => !sameGroup(other, shape) && !folded.has(identityOf(other)));
      if (unread.length > 0) {
        for (const other of unread) open.push({ shape: other });
        continue;
      }
      open.pop();
      // An own schema that is none adds nothing to the merge, and is the answer beside no parent.
      const own = schemaOf(shape) as Record<string, any>;
      const schemaMerged = (other: S) => (sameGroup(other, shape) ? schemaOf(other) : folded.get(identityOf(other)));
      folded.set(identityOf(shape), foldTypeExtends(own, over, (other) => schemaMerged(other as S)));
    }
    return folded.get(identityOf(start));
  };
}

/** The entries an `extends` field writes. */
export function writtenParents(extendsField: unknown): readonly unknown[] {
  if (!extendsField) return [];
  return Array.isArray(extendsField) ? extendsField : [extendsField];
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
  const resolved: Record<string, any>[] = [];
  for (const parent of writtenParents(extendsField)) {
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
