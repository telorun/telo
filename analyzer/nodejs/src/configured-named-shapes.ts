import { inheritedCapability } from "./extends-resolution.js";
import type { ResourceManifest } from "@telorun/sdk";
import { parseCanonicalTypeSchemaId } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { declaringModuleScope, definitionInScope } from "./module-alias-scope.js";
import { foldedNamedShapes, type NamedShapeDeclaration } from "./named-shape-extends.js";
import type { ModuleDocuments } from "./module-documents.js";
import { canonicalShapeSchema, withCanonicalRefSentinels } from "./resolve-schema-type-refs.js";
import { withCanonicalAnnotationKinds } from "./resolve-schema-ref-kinds.js";
import type { NamedShapeLookup } from "./schema-reference.js";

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

/** Whether `m` declares a named shape: a resource whose kind's capability is
 *  `Telo.Type`. */
export function declaresNamedShape(m: ResourceManifest, scope: ConfiguredShapeScope): boolean {
  if (typeof m.kind !== "string") return false;
  return (
    inheritedCapability(
      definitionInScope(scope.defs, m.kind, m.metadata, scope.aliases, scope.aliasesByModule),
      (k) => scope.defs.resolve(k),
    ) === "Telo.Type"
  );
}

/**
 * The named shapes one configuration holds, as that configuration holds them:
 * each declaration (already projected to the configuration) canonical in its
 * declaring module, its `extends` parents folded, `libraries`' shapes beside.
 * The one function behind both a witness's shapes in the analysis and a
 * running configuration's view (`AnalysisRegistry.forConfiguration`).
 */
export function configuredNamedShapes(
  declarations: Iterable<ResourceManifest>,
  scope: ConfiguredShapeScope,
  libraries: readonly NamedShapeDeclaration[],
): (module: string, name: string) => Record<string, any> | undefined {
  const declared: NamedShapeDeclaration[] = [];
  for (const m of declarations) {
    const module = (m.metadata as { module?: unknown } | undefined)?.module;
    const name = m.metadata?.name;
    if (typeof module !== "string" || typeof name !== "string") continue;
    if (!m.schema || typeof m.schema !== "object") continue;
    const moduleScope = declaringModuleScope(module, scope.aliases, scope);
    const declaringModule = (alias: string, name: string) => moduleScope.declaringModule(alias, name);
    declared.push({
      module,
      name,
      extends: (m as { extends?: unknown }).extends,
      schema: canonicalShapeSchema(
        withCanonicalRefSentinels(
          shapeSchemaWithCanonicalKinds(m.schema as Record<string, any>, moduleScope),
          module,
          declaringModule,
        ) as Record<string, any>,
        module,
        declaringModule,
      ),
    });
  }
  return foldedNamedShapes([...declared, ...libraries]);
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
  for (const library of options?.moduleDocuments ?? []) {
    const scope = declaringModuleScope(library.module, aliases, { aliasesByModule, rootModules });
    for (const doc of library.manifests) {
      const name = doc.metadata?.name;
      if (typeof name !== "string" || typeof doc.kind !== "string") continue;
      if (!doc.schema || typeof doc.schema !== "object") continue;
      if (inheritedCapability(defs.resolve(scope.resolveKind(doc.kind) ?? doc.kind), (k) => defs.resolve(k)) !== "Telo.Type") continue;
      let canonical: Record<string, any> | undefined;
      out.push({
        module: library.module,
        name,
        extends: (doc as { extends?: unknown }).extends,
        get schema() {
          canonical ??= withCanonicalRefSentinels(
            shapeSchemaWithCanonicalKinds(doc.schema as Record<string, any>, scope),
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
      inheritedCapability(definitionInScope(defs, m.kind, m.metadata, aliases, aliasesByModule), (k) => defs.resolve(k)) === "Telo.Type",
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
