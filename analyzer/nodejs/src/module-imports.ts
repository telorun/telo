/**
 * **The one reader of a module's imports**: the `imports:` map of its module
 * document and its top-level `Telo.Import` documents — never a `Telo.Import`
 * declared as a scope member, which contributes instance names only and which no
 * module call can reach. The names a module's CEL calls resolve through, the
 * module's alias table and the names a kind's contexts may not shadow read the
 * imports here.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { isModuleKind } from "./module-kinds.js";
import { isScopeMemberDeclaration } from "./scope-members.js";

/** One import of a module: the alias, the document writing it — the module
 *  document for an `imports:` entry, the `Telo.Import` otherwise — and the
 *  module declaring it, undefined for a module document declaring no name. */
export interface ModuleImport {
  readonly alias: string;
  readonly manifest: ResourceManifest;
  readonly module: string | undefined;
}

/** The imports `manifests` declare, in the order the documents are read. */
export function moduleImports(manifests: Iterable<ResourceManifest | null>): ModuleImport[] {
  const out: ModuleImport[] = [];
  for (const m of manifests) {
    if (!m) continue;
    if (isModuleKind(m.kind)) {
      const name = m.metadata?.name;
      const map = (m as { imports?: unknown }).imports;
      if (map === null || typeof map !== "object" || Array.isArray(map)) continue;
      const module = typeof name === "string" && name ? name : undefined;
      for (const alias of Object.keys(map as Record<string, unknown>)) out.push({ alias, manifest: m, module });
      continue;
    }
    if (m.kind !== "Telo.Import" || isScopeMemberDeclaration(m)) continue;
    const alias = m.metadata?.name;
    if (typeof alias === "string" && alias) out.push({ alias, manifest: m, module: declaringModuleKey(m) });
  }
  return out;
}

/** Lookup key for a manifest the entry itself owns — one that carries no
 *  `metadata.module` stamp. */
export const ROOT_MODULE_KEY = "";

/**
 * The module a manifest's OWN NAMES are written in, in the key shape this
 * table uses.
 *
 * `metadata.module` is not that module for every manifest: a re-exported
 * instance is emitted once per re-exporting module with `module` overwritten
 * (`forwardReExportManifests`), so a library's expression would be read in the
 * scope of a module that merely passes it on — reporting the aliases of one
 * author's file against another's. `metadata.moduleGlobals.module` is the
 * DECLARING module doc's own metadata and travels with the manifest unchanged,
 * so it answers where the text was written; `metadata.module` is the fallback
 * for everything that never crossed a boundary.
 *
 * The same rule `buildKernelGlobalsIndex` and the `module.<field>` scope follow,
 * and for the same reason: a forwarded manifest's globals are its library's.
 */
export function declaringModuleKey(manifest: ResourceManifest | undefined): string {
  const meta = manifest?.metadata as
    | { module?: unknown; moduleGlobals?: { module?: { name?: unknown } } }
    | undefined;
  const declared = meta?.moduleGlobals?.module?.name;
  if (typeof declared === "string" && declared) return declared;
  const stamped = meta?.module;
  return typeof stamped === "string" && stamped ? stamped : ROOT_MODULE_KEY;
}
