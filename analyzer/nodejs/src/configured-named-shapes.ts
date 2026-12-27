import { kindRole } from "./extends-resolution.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { parseCanonicalTypeSchemaId } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { declaringModuleScope, definitionInScope } from "./module-alias-scope.js";
import { foldedNamedShapes, type NamedShapeDeclaration } from "./named-shape-extends.js";
import type { ModuleDocuments } from "./module-documents.js";
import { canonicalShapeSchema, withCanonicalRefSentinels } from "./resolve-schema-type-refs.js";
import { withCanonicalAnnotationKinds } from "./resolve-schema-ref-kinds.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import { listRequests } from "./declaration-requests.js";
import { writtenShapeSchema } from "./derived-shape.js";
import { derivedShapeReader } from "./derived-shape-reader.js";
import { SYNTHESIZED_SCHEMA } from "./synthesized-schema.js";

/** What reading the named shapes of one configuration needs of its scope. */
export interface ConfiguredShapeScope {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: Set<string>;
}

/** Each written shape schema's copy per declaring scope, so a shape is derived
 *  once however many configurations fold it. */
const canonicalKindCopies = new WeakMap<object, WeakMap<object, Record<string, any>>>();

/**
 * A named shape's schema with every kind its annotations name canonical in
 * `scope`, the declaring module's — the form a registered definition's slots
 * have (`registeredDefinitionCopy`), so a slot a shape declares compares like
 * one a kind declares. A copy, or `schema` itself when no name changes; never
 * written to.
 */
export function shapeSchemaWithCanonicalKinds(
  schema: Record<string, any>,
  scope: Pick<AliasResolver, "resolveKindResult" | "resolveEnvironment">,
): Record<string, any> {
  let byScope = canonicalKindCopies.get(schema);
  if (!byScope) canonicalKindCopies.set(schema, (byScope = new WeakMap()));
  let copy = byScope.get(scope);
  if (!copy) byScope.set(scope, (copy = withCanonicalAnnotationKinds(schema, scope)));
  return copy;
}

/** Whether `m` declares a named shape: a resource whose kind's role is
 *  `Telo.Type`. */
export function declaresNamedShape(m: ResourceManifest, scope: ConfiguredShapeScope): boolean {
  if (typeof m.kind !== "string") return false;
  return (
    kindRole(
      definitionInScope(scope.defs, m.kind, m.metadata, scope.aliases, scope.aliasesByModule),
      (k) => scope.defs.resolve(k),
    ) === "Telo.Type"
  );
}

/**
 * The named shapes one configuration holds, as that configuration holds them:
 * each declaration (already projected to the configuration) canonical in its
 * declaring module, its `extends` parents folded, `libraries`' shapes beside.
 * A declaration writing no schema is a derived shape where its kind's schema
 * root synthesizes one, folded over `crossed` — the configuration's
 * declarations its synthesis crosses references into, read once a derived
 * shape is; `declarations` where the caller holds no more. The one function
 * behind both a witness's shapes in the analysis and a running configuration's
 * view (`AnalysisRegistry.forConfiguration`).
 */
export function configuredNamedShapes(
  declarations: Iterable<ResourceManifest>,
  scope: ConfiguredShapeScope,
  libraries: readonly NamedShapeDeclaration[],
  crossed?: () => readonly ResourceManifest[],
): (module: string, name: string) => Record<string, any> | undefined {
  const declared: NamedShapeDeclaration[] = [];
  const own = [...declarations];
  let derive: ((declaration: Record<string, any>) => Record<string, any> | undefined) | undefined;
  for (const m of own) {
    const module = (m.metadata as { module?: unknown } | undefined)?.module;
    const name = m.metadata?.name;
    if (typeof module !== "string" || typeof name !== "string") continue;
    const written = writtenShapeSchema(m.schema);
    if (written === undefined) {
      if (!derivesAtRoot(m, module, scope)) continue;
    } else if (!written || typeof written !== "object") continue;
    const moduleScope = declaringModuleScope(module, scope.aliases, scope);
    const declaringModule = (alias: string, name: string) => moduleScope.declaringModule(alias, name);
    const canonical = (schema: Record<string, any>) =>
      canonicalShapeSchema(
        withCanonicalRefSentinels(shapeSchemaWithCanonicalKinds(schema, moduleScope), module, declaringModule) as Record<string, any>,
        module,
        moduleScope,
      );
    if (written !== undefined) {
      declared.push({ module, name, extends: (m as { extends?: unknown }).extends, schema: canonical(written as Record<string, any>) });
      continue;
    }
    let folded: Record<string, any> | undefined;
    declared.push({
      module,
      name,
      extends: (m as { extends?: unknown }).extends,
      get schema() {
        derive ??= derivedShapeReaderOver(crossed?.() ?? own, scope, (id) => {
          const named = parseCanonicalTypeSchemaId(id);
          return (named ? fold(named.moduleName, named.typeName) : undefined) ?? scope.defs.shapeLookup(id);
        });
        return (folded ??= canonical(derive(m as unknown as Record<string, any>) ?? OPEN_OBJECT));
      },
    });
  }
  const fold = foldedNamedShapes([...declared, ...libraries]);
  return fold;
}

/**
 * Each imported library's own named shapes, read from its full documents: a
 * shape's `extends` may name one no forwarded declaration reaches, and the
 * kernel folds it all the same. Each `!ref` a schema holds is made canonical in
 * its library's scope, once, when a fold first reads it.
 */
export function libraryNamedShapes(
  options: { moduleDocuments?: readonly ModuleDocuments[] } | undefined,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  rootModules: Set<string>,
): NamedShapeDeclaration[] {
  const out: NamedShapeDeclaration[] = [];
  let libraryFold: ((module: string, name: string) => Record<string, any> | undefined) | undefined;
  for (const library of options?.moduleDocuments ?? []) {
    const scope = declaringModuleScope(library.module, aliases, { aliasesByModule, rootModules });
    let derive: ((declaration: Record<string, any>) => Record<string, any> | undefined) | undefined;
    for (const doc of library.manifests) {
      const name = doc.metadata?.name;
      if (typeof name !== "string" || typeof doc.kind !== "string") continue;
      const written = writtenShapeSchema(doc.schema);
      if (written !== undefined && (!written || typeof written !== "object")) continue;
      const definition = defs.resolve(scope.resolveKind(doc.kind) ?? doc.kind);
      if (kindRole(definition, (k) => defs.resolve(k)) !== "Telo.Type") continue;
      // A declaration writing no schema is a named shape where its kind's
      // schema root synthesizes one: a derived shape, folded where it is read.
      if (written === undefined && !synthesizesAtRoot(definition, defs)) continue;
      let canonical: Record<string, any> | undefined;
      out.push({
        module: library.module,
        name,
        extends: (doc as { extends?: unknown }).extends,
        get schema() {
          const own =
            written === undefined
              ? ((derive ??= derivedShapeReaderOver(library.manifests, { defs, aliases, aliasesByModule, rootModules }, (id) => {
                  const named = parseCanonicalTypeSchemaId(id);
                  return (named ? (libraryFold ??= foldedNamedShapes(out))(named.moduleName, named.typeName) : undefined) ?? defs.shapeLookup(id);
                }))(doc as unknown as Record<string, any>) ?? OPEN_OBJECT)
              : (written as Record<string, any>);
          canonical ??= withCanonicalRefSentinels(
            shapeSchemaWithCanonicalKinds(own, scope),
            library.module,
            (alias, name) => scope.declaringModule(alias, name),
          ) as Record<string, any>;
          return canonical;
        },
      });
    }
  }
  return out;
}

const OPEN_OBJECT: Record<string, any> = { type: "object" };

/** Whether `m`, a declaration writing no schema, is a derived shape: its kind,
 *  read in `module`, a `Telo.Type` whose schema root synthesizes. */
function derivesAtRoot(m: ResourceManifest, module: string, scope: ConfiguredShapeScope): boolean {
  if (typeof m.kind !== "string") return false;
  const kinds = declaringModuleScope(module, scope.aliases, scope);
  const definition = scope.defs.resolve(kinds.resolveKind(m.kind) ?? m.kind);
  return kindRole(definition, (k) => scope.defs.resolve(k)) === "Telo.Type" && synthesizesAtRoot(definition, scope.defs);
}

/** The derived shape of each declaration, its references crossed into
 *  `crossed` and the named shapes it reads answered by `shapes`. A derived shape
 *  read while it is being derived — one reading itself — is open. */
function derivedShapeReaderOver(
  crossed: readonly ResourceManifest[],
  scope: ConfiguredShapeScope,
  shapes: NamedShapeLookup,
): (declaration: Record<string, any>) => Record<string, any> | undefined {
  const requests = listRequests(crossed, { shapes, derivedShapeReader: (r) => derivedShapeReader(scope, r) });
  const deriving = new Set<object>();
  return (declaration) => {
    if (deriving.has(declaration)) return undefined;
    deriving.add(declaration);
    try {
      return requests.derivedShapeOf?.(declaration);
    } finally {
      deriving.delete(declaration);
    }
  };
}

/** Whether `definition`'s schema root carries `x-telo-synthesized-schema`. */
function synthesizesAtRoot(definition: ResourceDefinition | undefined, defs: DefinitionRegistry): boolean {
  const schema = definition ? (defs.effectiveSchemaOf(definition) as Record<string, any> | undefined) : undefined;
  return !!schema && typeof schema === "object" && schema[SYNTHESIZED_SCHEMA] !== undefined;
}

/** The named shapes `manifests` declare, each kind read in its own module. */
export function namedShapesAmong(
  manifests: readonly ResourceManifest[],
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): ResourceManifest[] {
  return manifests.filter(
    (m) =>
      typeof m.kind === "string" &&
      kindRole(definitionInScope(defs, m.kind, m.metadata, aliases, aliasesByModule), (k) => defs.resolve(k)) === "Telo.Type",
  );
}

/**
 * The named shapes a forward view reads `self`'s defaults through: the
 * registry's, else one `declarations` (named shapes) or an imported library
 * declares — views are built before a library's shapes, and on the union before
 * any shape, are registered.
 */
export function viewShapeLookup(
  scope: ConfiguredShapeScope,
  declarations: () => readonly ResourceManifest[],
  options: { moduleDocuments?: readonly ModuleDocuments[] } | undefined,
): NamedShapeLookup {
  let declared: ((module: string, name: string) => Record<string, any> | undefined) | undefined;
  return (id) => {
    const registered = scope.defs.shapeLookup(id);
    if (registered) return registered;
    const named = parseCanonicalTypeSchemaId(id);
    if (!named) return undefined;
    declared ??= configuredNamedShapes(
      declarations(),
      scope,
      libraryNamedShapes(options, scope.defs, scope.aliases, scope.aliasesByModule, scope.rootModules),
    );
    return declared(named.moduleName, named.typeName);
  };
}
