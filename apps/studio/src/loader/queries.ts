import type { EngineKinds } from "../language/kind-schema-store";
import type {
  AvailableKind,
  ImportedModuleConfig,
  ParsedManifest,
  ParsedResource,
  Workspace,
} from "../model";
import { resolveExtendsTarget } from "./declaring-scope";
import { reexportedKindsReader } from "./reexported-kinds";
import { workspaceSchemas } from "./module-schemas";
import { normalizePath, pathDirname, toPascalCase, toRelativeSource } from "./paths";

/** The kinds `manifest` imports. `engineKinds` is what the module's engine says
 *  of each, by canonical kind; a kind it does not say, or whose schema has not
 *  arrived yet, is read from the workspace. */
export function getAvailableKinds(
  workspace: Workspace,
  manifest: ParsedManifest,
  engineKinds?: EngineKinds | null,
): AvailableKind[] {
  const result: AvailableKind[] = [];
  const reexportedKinds = reexportedKindsReader(workspace);
  const kindOf = (alias: string, owner: ParsedManifest, r: ParsedResource): AvailableKind => ({
    fullKind: `${alias}.${r.name}`,
    alias,
    kindName: r.name,
    ...declaredKindReading(workspace, owner, r, engineKinds),
    topology: typeof r.fields.topology === "string" ? (r.fields.topology as string) : undefined,
    categories: r.categories ?? owner.metadata.categories ?? [],
    description: r.description,
  });
  for (const imp of manifest.imports) {
    if (!imp.resolvedPath) continue;
    const mod = workspace.modules.get(imp.resolvedPath);
    if (!mod) continue;
    for (const r of mod.resources) {
      if (r.kind === "Telo.Definition") result.push(kindOf(imp.name, mod, r));
    }
    // What the import re-exports is listed under the alias it was reached by,
    // keeping its owner's schema and capability.
    for (const re of reexportedKinds(mod)) {
      result.push(kindOf(imp.name, re.owner, re.definition));
    }
  }
  return result;
}

/** Per import alias, the declared `variables:` / `secrets:` contract of the
 *  library it resolves to.
 *
 *  An alias is PRESENT whenever its library was read, even when that library
 *  declares nothing — "accepts no variables" and "we could not find out" are
 *  different answers, and only the first one closes the set of names an importer
 *  may write. An alias the workspace could not load is absent; the editor never
 *  guesses a contract it has not read. */
export function getImportedConfig(
  workspace: Workspace,
  manifest: ParsedManifest,
): Map<string, ImportedModuleConfig> {
  const out = new Map<string, ImportedModuleConfig>();
  for (const imp of manifest.imports) {
    if (!imp.resolvedPath) continue;
    const mod = workspace.modules.get(imp.resolvedPath);
    if (!mod) continue;
    out.set(imp.name, {
      ...(mod.variables ? { variables: mod.variables } : {}),
      ...(mod.secrets ? { secrets: mod.secrets } : {}),
    });
  }
  return out;
}

/** The capability and schema of the kind `definition` declares in `owner`: the
 *  engine's when it says them, else read from the workspace. What a new
 *  declaration is written with is the engine's alone. */
export function declaredKindReading(
  workspace: Workspace,
  owner: ParsedManifest,
  definition: Pick<ParsedResource, "name" | "module" | "fields">,
  engineKinds?: EngineKinds | null,
): Pick<AvailableKind, "capability" | "schema" | "newDeclaration"> {
  const engine = engineKinds?.get(`${definition.module ?? owner.metadata.name}.${definition.name}`);
  return {
    capability: engine ? engine.capability : resolveCapability(workspace, owner, definition.fields),
    schema:
      engine?.schema ??
      workspaceSchemas(workspace).kindSchema(owner, (definition.fields.schema ?? {}) as Record<string, unknown>),
    ...(engine?.newDeclaration ? { newDeclaration: engine.newDeclaration } : {}),
  };
}

/** A kind's capability — its own when it declares one, else the one it inherits
 *  along `extends`.
 *
 *  Omitting `capability:` to inherit the ancestor's is the sanctioned spelling,
 *  so reading the field alone leaves every implementation kind without one.
 *  Each hop resolves in its own declaring module's aliases, so a chain crossing
 *  library boundaries walks correctly. A `Telo.Abstract` parent counts: a
 *  contract declares the capability its implementations inherit.
 *
 *  Empty when nothing in reach declares one — a built-in `Telo.*` parent owns no
 *  module the workspace can read. Empty rather than undefined so a caller cannot
 *  be handed a value its type says it will never see: this used to be cast from
 *  the raw field, and an inherited-capability kind blanked the editor the moment
 *  it was imported.
 *
 *  Read only for an engine that predates `telo/kindSchema`, whose model gives a
 *  kind's own capability alone; delete it when those engines are dropped. */
export function resolveCapability(
  workspace: Workspace,
  declaring: ParsedManifest,
  fields: Record<string, unknown>,
): string {
  let module = declaring;
  let current = fields;
  // A cycle is a manifest error the analyzer reports on its own line; here it
  // only has to terminate.
  const seen = new Set<string>();
  for (;;) {
    if (typeof current.capability === "string") return current.capability;
    const target = resolveExtendsTarget(workspace, module, current.extends);
    if (!target) return "";
    const key = `${target.module.filePath}#${target.kindName}`;
    if (seen.has(key)) return "";
    seen.add(key);
    const parent = target.module.resources.find(
      (r) =>
        (r.kind === "Telo.Definition" || r.kind === "Telo.Abstract") && r.name === target.kindName,
    );
    if (!parent) return "";
    module = target.module;
    current = parent.fields;
  }
}

/** Returns true if `libraryPath` is transitively imported by any Application
 *  in the workspace. Used to mark "no importers" on unwired libraries. */
export function hasApplicationImporter(workspace: Workspace, libraryPath: string): boolean {
  const visited = new Set<string>();
  const queue: string[] = [libraryPath];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const importers = workspace.importedBy.get(current);
    if (!importers) continue;
    for (const importerPath of importers) {
      const importer = workspace.modules.get(importerPath);
      if (!importer) continue;
      if (importer.kind === "Application") return true;
      queue.push(importerPath);
    }
  }
  return false;
}

/** True when `filePath` belongs to the workspace directory (not an external
 *  import). Used to decide which modules appear in the WorkspaceTree. */
export function isWorkspaceModule(workspace: Workspace, filePath: string): boolean {
  const root = workspace.rootDir.endsWith("/") ? workspace.rootDir : workspace.rootDir + "/";
  return filePath.startsWith(root);
}

/** The module a file belongs to: the file itself when it is a module's manifest,
 *  else the module whose `include:` partial it is. Undefined for a file no
 *  loaded module owns. */
export function moduleOwningFile(workspace: Workspace, filePath: string): string | undefined {
  const key = normalizePath(filePath);
  for (const modulePath of workspace.modules.keys()) {
    if (normalizePath(modulePath) === key) return modulePath;
  }
  for (const [modulePath, manifest] of workspace.modules) {
    if (manifest.resources.some((r) => r.sourceFile && normalizePath(r.sourceFile) === key)) {
      return modulePath;
    }
  }
  return undefined;
}

/** The module at `filePath` and every loaded module nested in its directory at
 *  any depth — what deleting that module takes with it. */
export function moduleSubtree(workspace: Workspace, filePath: string): string[] {
  const dir = pathDirname(filePath) + "/";
  return [...workspace.modules.keys()].filter((p) => p === filePath || p.startsWith(dir));
}

/** True when the workspace directory holds no module of its own — whatever
 *  external imports a since-deleted module left loaded. */
export function hasNoWorkspaceModules(workspace: Workspace): boolean {
  for (const filePath of workspace.modules.keys()) {
    if (isWorkspaceModule(workspace, filePath)) return false;
  }
  return true;
}

/** The workspace module to open when one first appears in an empty workspace:
 *  an Application before a Library, then the shortest path. */
export function firstWorkspaceModule(workspace: Workspace): string | null {
  let best: { path: string; application: boolean } | null = null;
  for (const [filePath, module] of workspace.modules) {
    if (!isWorkspaceModule(workspace, filePath)) continue;
    const application = module.kind === "Application";
    if (
      !best ||
      (application && !best.application) ||
      (application === best.application &&
        (filePath.length < best.path.length || (filePath.length === best.path.length && filePath < best.path)))
    ) {
      best = { path: filePath, application };
    }
  }
  return best?.path ?? null;
}

/** A workspace-local `Telo.Library` the active module could import directly,
 *  with the relative source and a deduped PascalCase alias ready to write. */
export interface ImportableLibrary {
  filePath: string;
  name: string;
  source: string;
  alias: string;
}

/** Workspace-local libraries the active module can import: excludes the active
 *  module itself and any library it already imports (matched by resolved path).
 *  Sorted by name; aliases are made unique against the module's existing import
 *  aliases so a direct pick never collides. */
export function getImportableLibraries(
  workspace: Workspace,
  activeModulePath: string,
): ImportableLibrary[] {
  const active = workspace.modules.get(activeModulePath);
  const importedPaths = new Set(
    (active?.imports ?? []).map((imp) => imp.resolvedPath).filter((p): p is string => p != null),
  );
  const usedAliases = new Set((active?.imports ?? []).map((imp) => imp.name));

  const libraries: ParsedManifest[] = [];
  for (const [filePath, module] of workspace.modules) {
    if (filePath === activeModulePath) continue;
    if (module.kind !== "Library") continue;
    if (!isWorkspaceModule(workspace, filePath)) continue;
    if (importedPaths.has(filePath)) continue;
    libraries.push(module);
  }
  libraries.sort((a, b) => a.metadata.name.localeCompare(b.metadata.name));

  return libraries.map((module) => ({
    filePath: module.filePath,
    name: module.metadata.name,
    source: toRelativeSource(activeModulePath, module.filePath),
    alias: uniqueAlias(toPascalCase(module.metadata.name) || "Library", usedAliases),
  }));
}

/** Picks the first non-colliding alias (`Alias`, `Alias2`, `Alias3`, …) and
 *  reserves it so later libraries in the same batch stay unique too. */
function uniqueAlias(base: string, used: Set<string>): string {
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) candidate = `${base}${n++}`;
  used.add(candidate);
  return candidate;
}
