import {
  AnalysisRegistry,
  isBuiltinVocabularyRoot,
  isModuleKind,
  kindDeclarationOf,
  kindRole,
  migrateManifests,
  moduleIdentityOf,
  registerLoadedGraph,
  type LoadedGraph,
} from "@telorun/analyzer";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";

/** One kind a module declares and its role: the nearest role along its
 *  `extends:` chain, or `null` when the chain reaches none. */
export interface KindRoleEntry {
  name: string;
  role: string | null;
}

const BUILTIN_PREFIX = "Telo.";

/**
 * The role of every kind a module's documents declare — each `Telo.Definition`,
 * `Telo.Abstract` and `Telo.NeedType` — in document order, read from the
 * migrated documents. A chain that stays in the module or reaches the built-in
 * vocabulary is read from the text alone; one leaving the module through an
 * import is read from the module's loaded import closure (`closure`), and is
 * undefined when that does not load — the loader's refusal already reported.
 * The `Telo.Builtins` archive is read alone: its documents are the built-ins.
 */
export async function readKindRoles(
  source: string,
  documents: readonly unknown[],
  closure: () => Promise<LoadedGraph | undefined>,
): Promise<KindRoleEntry[] | undefined> {
  const manifests = documents.map((doc) => (doc && typeof doc === "object" ? structuredClone(doc) : null)) as Array<
    ResourceManifest | null
  >;
  migrateManifests({ source, manifests });
  const builtins = isBuiltinVocabularyRoot(manifests[0]);
  const moduleName = (manifests.find((m) => m && isModuleKind(m.kind))?.metadata as { name?: unknown } | undefined)
    ?.name;

  const declarations: ResourceDefinition[] = [];
  for (const manifest of manifests) {
    const declaration = kindDeclarationOf(manifest ?? undefined) as ResourceDefinition | undefined;
    if (typeof declaration?.metadata?.name !== "string") continue;
    // An archive's documents are the built-ins themselves, the `Telo` module's.
    declarations.push(builtins ? { ...declaration, metadata: { ...declaration.metadata, module: "Telo" } } : declaration);
  }
  const own = new Map(declarations.map((declaration) => [declaration.metadata.name, declaration]));
  const vocabulary = new AnalysisRegistry();

  let leaves = false;
  const resolve = (kind: string): ResourceDefinition | undefined => {
    const dot = kind.indexOf(".");
    const prefix = dot < 0 ? "" : kind.slice(0, dot);
    const name = kind.slice(dot + 1);
    if (builtins) return prefix === "Telo" ? own.get(name) : undefined;
    if (kind.startsWith(BUILTIN_PREFIX)) return vocabulary.resolveDefinition(kind) as ResourceDefinition | undefined;
    if (prefix === "Self" || prefix === moduleName) return own.get(name);
    leaves = true;
    return undefined;
  };
  const local = declarations.map((declaration) => ({
    name: declaration.metadata.name,
    role: kindRole(declaration, resolve) ?? null,
  }));
  if (!leaves) return local;

  const graph = await closure();
  if (!graph) return undefined;
  const registry = new AnalysisRegistry();
  registerLoadedGraph(graph, registry);
  const identity = moduleIdentityOf(graph, graph.entry);
  return declarations.map((declaration) => ({
    name: declaration.metadata.name,
    role: registry.effectiveKind(`${identity}.${declaration.metadata.name}`)?.role ?? null,
  }));
}
