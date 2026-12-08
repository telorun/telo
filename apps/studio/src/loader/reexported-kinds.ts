import {
  kindDocumentIn,
  libraryReexports,
  markedImports,
  parseExportEntry,
  isModuleKind,
  type LoadedFile,
  type LoadedModule,
} from "@telorun/analyzer";
import type { ParsedManifest, ParsedResource, Workspace } from "../model";
import { normalizePath } from "./paths";

/** A kind a library exports without declaring it, with the module that does.
 *  The kind keeps its owner's identity: its schema and capability are read there. */
export interface ReexportedKind {
  name: string;
  owner: ParsedManifest;
  definition: ParsedResource;
}

type Scope = Parameters<typeof libraryReexports>[0];

/** The workspace's modules as the analyzer's loaded graph, so the one reader of
 *  computed re-exports (`libraryReexports`) answers for the editor too. */
function loadedScope(workspace: Workspace): {
  scope: Scope;
  loaded: Map<ParsedManifest, LoadedModule>;
} {
  const modules = new Map<string, LoadedModule>();
  const loaded = new Map<ParsedManifest, LoadedModule>();
  for (const [key, manifest] of workspace.modules) {
    const owner = workspace.documents.get(normalizePath(manifest.filePath))?.loaded;
    if (!owner) continue;
    const partialKeys = new Set<string>();
    for (const r of manifest.resources) {
      if (r.sourceFile && normalizePath(r.sourceFile) !== normalizePath(manifest.filePath)) {
        partialKeys.add(normalizePath(r.sourceFile));
      }
    }
    const partials = [...partialKeys].flatMap((p) => workspace.documents.get(p)?.loaded ?? []);
    const module = { owner, partials };
    modules.set(key, module);
    loaded.set(manifest, module);
  }
  const importEdges: Scope["importEdges"] = new Map();
  for (const [key, manifest] of workspace.modules) {
    const module = modules.get(key);
    if (!module) continue;
    const edges = new Map<string, Scope["importEdges"] extends Map<string, Map<string, infer E>> ? E : never>();
    for (const imp of manifest.imports) {
      const target = imp.resolvedPath ? workspace.modules.get(imp.resolvedPath) : undefined;
      if (!imp.resolvedPath || !target || !modules.has(imp.resolvedPath)) continue;
      edges.set(imp.name, {
        targetSource: imp.resolvedPath,
        targetRef: imp.source,
        targetModuleName: target.metadata.name,
        targetNamespace: null,
      });
    }
    importEdges.set(module.owner.source, edges);
  }
  return { scope: { modules, importEdges }, loaded };
}

const writtenKindExports = (module: ParsedManifest): string[] =>
  Array.isArray(module.exports?.kinds)
    ? module.exports.kinds.filter((e): e is string => typeof e === "string")
    : [];

/** The module document's `imports:` as the loaded file holds it, which keeps
 *  the `reexport` mark the parsed manifest drops. */
const marks = (file: LoadedFile | undefined): string[] =>
  markedImports(file?.manifests.find((m) => m && isModuleKind(m.kind)));

export type ReexportedKindsOf = (library: ParsedManifest) => ReexportedKind[];

/** A reader of the kinds a library exports through an import — written
 *  `exports.kinds: [Alias.Kind]` entries and the computed ones its
 *  `reexport: true` imports bring — each resolved, through every hop, to the
 *  module declaring it. Names the library declares itself are not listed. The
 *  loaded graph is built once, on the first library that re-exports. */
export function reexportedKindsReader(workspace: Workspace): ReexportedKindsOf {
  let built: (ReturnType<typeof loadedScope> & { parsedOf: Map<LoadedModule, ParsedManifest> }) | undefined;
  return (library) => {
    const written = writtenKindExports(library).map(parseExportEntry).filter((e) => e.alias && e.alias !== "Self");
    const ownFile = workspace.documents.get(normalizePath(library.filePath))?.loaded;
    if (marks(ownFile).length === 0 && written.length === 0) return [];
    if (!built) {
      const read = loadedScope(workspace);
      built = { ...read, parsedOf: new Map([...read.loaded].map(([manifest, module]) => [module, manifest])) };
    }
    const { scope, loaded, parsedOf } = built;
    const lm = loaded.get(library);
    if (!lm) return [];

    const computed =
      marks(lm.owner).length > 0 ? libraryReexports(scope, lm).entries.filter((e) => e.list === "kinds") : [];
    const entries = [...written.map((e) => ({ name: e.name, alias: e.alias! })), ...computed];
    const own = new Set(library.resources.filter((r) => r.kind === "Telo.Definition").map((r) => r.name));
    const out = new Map<string, ReexportedKind>();
    for (const { name, alias } of entries) {
      if (own.has(name) || out.has(name)) continue;
      const found = kindDocumentIn(scope, lm, `${alias}.${name}`);
      const owner = found && parsedOf.get(found.module);
      const definition = owner?.resources.find((r) => r.kind === "Telo.Definition" && r.name === name);
      if (owner && definition) out.set(name, { name, owner, definition });
    }
    return [...out.values()];
  };
}
