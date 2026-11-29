import { declarableBuiltinKinds } from "@telorun/analyzer";
import { moduleRootKind, moduleRootResource } from "./application-adapter";
import {
  getAvailableKinds,
  getImportedConfig,
  normalizePath,
  resolveCapability,
} from "./loader";
import type {
  AvailableKind,
  ModuleSourceFile,
  ModuleViewData,
  ParsedManifest,
  Workspace,
} from "./model";
import { workspaceSchemas } from "./loader/module-schemas";
import { moduleParseError } from "./yaml-document";

let builtinKinds: AvailableKind[] | undefined;

/** The kinds the built-in vocabulary lets a module declare, as the analyzer
 *  registers them: no import brings them in, so they are read from it. */
function builtinAvailableKinds(): AvailableKind[] {
  return (builtinKinds ??= declarableBuiltinKinds().map((definition) => {
    const name = definition.metadata.name as string;
    const metadata = definition.metadata as { description?: string; categories?: string[] };
    return {
      fullKind: `Telo.${name}`,
      alias: "Telo",
      kindName: name,
      capability: (definition as { capability?: string }).capability ?? "",
      topology: (definition as { topology?: string }).topology,
      schema: (definition.schema ?? {}) as Record<string, unknown>,
      categories: metadata.categories ?? [],
      description: metadata.description,
      builtin: true,
    };
  }));
}

/**
 * Builds the stable view data contract from application state.
 *
 * Merges the built-in kinds, imported kinds (from `getAvailableKinds`) and locally-defined kinds
 * (from `Telo.Definition` resources in the manifest) into a single map.
 */
export function buildModuleViewData(
  workspace: Workspace,
  manifest: ParsedManifest,
): ModuleViewData {
  const kinds = new Map<string, AvailableKind>();
  const schemas = workspaceSchemas(workspace);

  for (const kind of builtinAvailableKinds()) kinds.set(kind.fullKind, kind);

  // Imported kinds
  for (const kind of getAvailableKinds(workspace, manifest)) {
    kinds.set(kind.fullKind, kind);
  }

  // Locally-defined kinds (Telo.Definition resources in the same module)
  for (const resource of manifest.resources) {
    if (resource.kind !== "Telo.Definition") continue;
    const fullKind = `${resource.module ?? manifest.metadata.name}.${resource.name}`;
    kinds.set(fullKind, {
      fullKind,
      alias: resource.module ?? manifest.metadata.name,
      kindName: resource.name,
      capability: resolveCapability(workspace, manifest, resource.fields),
      topology: typeof resource.fields.topology === "string" ? resource.fields.topology : undefined,
      // Read in this module's own alias scope, exactly as an imported kind's is
      // — a local kind's constraints are alias-qualified too.
      schema: schemas.kindSchema(
        manifest,
        (resource.fields.schema ?? {}) as Record<string, unknown>,
      ),
      categories: resource.categories ?? manifest.metadata.categories ?? [],
      description: resource.description,
    });
  }

  // Surface the module root (Application or Library) as a synthesized kind +
  // resource so every view finds it through the same `kinds` /
  // `manifest.resources` lookups the rest of the resources use. `viewData` is a
  // pure view projection (not the analyzer / persistence manifest), so
  // augmenting its resource list here is local to the views and never leaks
  // into analysis or save.
  const rootKind = moduleRootKind(manifest);
  kinds.set(rootKind.fullKind, rootKind);
  const projectedManifest: ParsedManifest = {
    ...manifest,
    resources: [moduleRootResource(manifest), ...manifest.resources],
  };
  return {
    manifest: projectedManifest,
    kinds,
    importedConfig: getImportedConfig(workspace, manifest),
    schemas: schemas.forModule(manifest),
    sourceFiles: collectSourceFiles(workspace, manifest),
  };
}

/** Collects the per-file source text for every file the module spans. Owner
 *  first, then partials in deterministic (alphabetical) order. Skips files
 *  that aren't tracked in `workspace.documents` (shouldn't happen under
 *  normal load, but defensively so we don't crash the source view). */
function collectSourceFiles(workspace: Workspace, manifest: ParsedManifest): ModuleSourceFile[] {
  const ownerKey = normalizePath(manifest.filePath);
  const partialKeys = new Set<string>();
  for (const r of manifest.resources) {
    if (r.sourceFile) {
      const key = normalizePath(r.sourceFile);
      if (key !== ownerKey) partialKeys.add(key);
    }
  }

  const out: ModuleSourceFile[] = [];
  const ownerDoc = workspace.documents.get(ownerKey);
  if (ownerDoc) {
    const err = moduleParseError(ownerDoc);
    out.push({
      filePath: ownerDoc.filePath,
      text: ownerDoc.loaded.text,
      documents: ownerDoc.loaded.astDocuments,
      ...(err ? { parseError: err } : {}),
    });
  }

  for (const key of [...partialKeys].sort()) {
    const doc = workspace.documents.get(key);
    if (!doc) continue;
    const err = moduleParseError(doc);
    out.push({
      filePath: doc.filePath,
      text: doc.loaded.text,
      documents: doc.loaded.astDocuments,
      ...(err ? { parseError: err } : {}),
    });
  }

  return out;
}
