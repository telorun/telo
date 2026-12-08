import type { ResourceManifest } from "@telorun/sdk";

/**
 * Export entries: the `Alias.Name` grammar of `exports.resources` / `exports.kinds`, the
 * per-module table of exported kinds and environments resolved through re-exports,
 * and the stamps that carry them onto each `Telo.Import`.
 * `flatten-for-analyzer.ts` re-exports every name here.
 */

/** One parsed `exports.resources` / `exports.kinds` entry. `name` is the exported
 *  instance name or kind suffix (the part after the dot, or the whole entry); `alias`
 *  (when set) is this library's own import the entry RE-EXPORTS from. */
export interface ParsedExportEntry {
  name: string;
  alias?: string;
}

/** Parse a single dotted export entry: `Alias.Name` → `{name: "Name", alias: "Alias"}`,
 *  bare `Name` → `{name: "Name"}`. The single grammar for `exports.resources` and
 *  `exports.kinds`, shared by the kernel's import controller and the analyzer/editor so
 *  the dotted-name split can't drift. A leading dot (`.Name`) has no alias by design —
 *  the empty prefix isn't a valid alias. */
export function parseExportEntry(entry: string): ParsedExportEntry {
  const dot = entry.indexOf(".");
  return dot > 0 ? { name: entry.slice(dot + 1), alias: entry.slice(0, dot) } : { name: entry };
}

/** Resolve every library's `exports.kinds` to a per-module map `suffix → canonical
 *  <owningModule>.<Kind>`, following re-exports (`Alias.Kind`) transitively via a fixpoint.
 *  `modules` lists each library's name + its raw `exports.kinds`, and the `Alias.Kind` entries
 *  its `reexport: true` imports bring (`reexportedKinds`), which join the table without making
 *  an ungated module gated; `aliasToModule(module, alias)` maps one of that module's import
 *  aliases to the imported module's name. Graph-agnostic — shared by the CLI graph path and
 *  the editor's workspace projection. */
export function resolveExportedKinds(
  modules: ReadonlyArray<{
    module: string;
    exportsKinds: readonly string[] | undefined;
    reexportedKinds?: readonly string[];
  }>,
  aliasToModule: (module: string, alias: string) => string | undefined,
): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  // Modules declaring NO `exports.kinds` export every kind they define (the legacy permissive
  // default), so they have no table to look a re-exported suffix up in. `[]` is a real gate
  // that exports nothing — the two must stay distinguishable here.
  const ungated = new Set(
    modules.filter((m) => m.exportsKinds === undefined).map((m) => m.module),
  );
  const tableFor = (m: string): Map<string, string> => {
    let t = out.get(m);
    if (!t) out.set(m, (t = new Map()));
    return t;
  };
  for (let pass = 0; pass <= modules.length; pass++) {
    let changed = false;
    for (const { module, exportsKinds, reexportedKinds } of modules) {
      const table = tableFor(module);
      for (const entry of [...(exportsKinds ?? []), ...(reexportedKinds ?? [])]) {
        const { name: suffix, alias } = parseExportEntry(entry);
        if (table.has(suffix)) continue;
        if (!alias) {
          table.set(suffix, `${module}.${suffix}`);
          changed = true;
          continue;
        }
        const source = aliasToModule(module, alias);
        // Re-exporting FROM an ungated module resolves straight to it: every kind such a
        // module declares is reachable, and the kernel's export table agrees — the shape the
        // migration path relies on (a gated wrapper over an already-published, ungated module).
        const canonical = source
          ? (out.get(source)?.get(suffix) ??
            (ungated.has(source) ? `${source}.${suffix}` : undefined))
          : undefined;
        if (canonical) {
          table.set(suffix, canonical);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return out;
}

/** Stamp `metadata.reExportedKinds` (suffix → canonical kind) onto every `Telo.Import` whose
 *  target re-exports kinds, so the analyzer can register the re-export mappings. Only entries
 *  that point at a module OTHER than the import's own target are stamped (genuine re-exports;
 *  a locally-defined kind resolves through the normal alias path). Stamped on `metadata` (which
 *  permits additional properties, like `resolvedModuleName`) since the `Telo.Import` schema
 *  forbids extra top-level fields. Shared by both paths. */
export function stampReExportedKinds(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  exportedKinds: Map<string, Map<string, string>>,
): void {
  for (const { manifest, targetModule } of imports) {
    const table = exportedKinds.get(targetModule);
    if (!table) continue;
    const reExported: Record<string, string> = {};
    for (const [suffix, canonical] of table) {
      if (canonical !== `${targetModule}.${suffix}`) reExported[suffix] = canonical;
    }
    if (Object.keys(reExported).length === 0) continue;
    (manifest.metadata as Record<string, unknown>).reExportedKinds = reExported;
  }
}

/** Stamp `metadata.exportedKinds` (the target's `exports.kinds` gate as bare suffixes) onto
 *  every `Telo.Import` whose target declares one, so the analyzer enforces the same gate the
 *  kernel does. Stamped on `metadata` for the same reason as `reExportedKinds` — the
 *  `Telo.Import` schema forbids extra top-level fields.
 *
 *  The gate comes from the DECLARED entries, parsed exactly as the kernel parses them
 *  (`parseExportEntry` — `Alias.Kind` yields `Kind`), never from the resolved re-export
 *  table. That table drops a re-export whose source module declares no `exports.kinds`, so
 *  deriving the gate from it would reject `exports.kinds: [Cee.Thing]` — a gate the kernel
 *  honours — as "not exported".
 *
 *  A target that declares no `exports.kinds` is absent from `gatedModules` and goes unstamped,
 *  which the analyzer reads as unrestricted. That is the legacy permissive default, kept so
 *  already-published module versions stay importable; making kinds private by default means
 *  stamping every loaded target instead, which breaks those versions (see import-controller). */
export function stampExportedKinds(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  declaredKinds: ReadonlyMap<string, readonly string[]>,
): void {
  for (const { manifest, targetModule } of imports) {
    const declared = declaredKinds.get(targetModule);
    if (!declared) continue;
    (manifest.metadata as Record<string, unknown>).exportedKinds = [...declared];
  }
}

/** Every library's exported evaluation environments, `suffix → canonical
 *  <owningModule>.<Name>`: an `exports.resources` entry naming an environment the
 *  library declares, or — `Alias.Name`, followed transitively — one its import
 *  exports. `aliasToModule` maps one of a module's import aliases to the module
 *  it imports. */
export function resolveExportedEnvironments(
  modules: ReadonlyArray<{ module: string; exported: readonly unknown[]; declared: ReadonlySet<string> }>,
  aliasToModule: (module: string, alias: string) => string | undefined,
): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>(modules.map(({ module }) => [module, new Map()]));
  for (let pass = 0; pass <= modules.length; pass++) {
    let changed = false;
    for (const { module, exported, declared } of modules) {
      const table = out.get(module)!;
      for (const entry of exported) {
        if (typeof entry !== "string") continue;
        const { name, alias } = parseExportEntry(entry);
        if (table.has(name)) continue;
        const source = alias ? aliasToModule(module, alias) : undefined;
        const canonical = alias ? source && out.get(source)?.get(name) : declared.has(name) ? `${module}.${name}` : undefined;
        if (!canonical) continue;
        table.set(name, canonical);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out;
}

/** Stamp `metadata.exportedEnvironments` (name → canonical environment) onto every
 *  `Telo.Import` whose target exports evaluation environments, on `metadata` for the
 *  reason `exportedKinds` is. */
export function stampExportedEnvironments(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  environments: ReadonlyMap<string, ReadonlyMap<string, string>>,
): void {
  for (const { manifest, targetModule } of imports) {
    const table = environments.get(targetModule);
    if (!table || table.size === 0) continue;
    (manifest.metadata as Record<string, unknown>).exportedEnvironments = Object.fromEntries(table);
  }
}

/** Every library's exported instances and named shapes, `name → owning module`:
 *  a bare `exports.resources` entry is the library's own, an `Alias.Name` entry
 *  is followed through each re-exporting hop to the module that declares it. The
 *  one rule a named shape's canonical id is derived by (`AliasResolver.declaringModule`),
 *  so a re-exported shape keeps its owner's identity. `aliasToModule` maps one of a
 *  module's import aliases to the module it imports. */
export function resolveExportedResourceOwners(
  modules: ReadonlyArray<{ module: string; exported: readonly unknown[] }>,
  aliasToModule: (module: string, alias: string) => string | undefined,
): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>(modules.map(({ module }) => [module, new Map()]));
  for (let pass = 0; pass <= modules.length; pass++) {
    let changed = false;
    for (const { module, exported } of modules) {
      const table = out.get(module)!;
      for (const entry of exported) {
        if (typeof entry !== "string") continue;
        const { name, alias } = parseExportEntry(entry);
        if (table.has(name)) continue;
        const owner =
          alias && alias !== "Self" ? out.get(aliasToModule(module, alias) ?? "")?.get(name) : module;
        if (!owner) continue;
        table.set(name, owner);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out;
}

/** Stamp `metadata.reExportedResources` (name → owning module) onto every
 *  `Telo.Import` whose target re-exports an instance or shape another module
 *  declares, on `metadata` for the reason `reExportedKinds` is. */
export function stampReExportedResources(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  owners: ReadonlyMap<string, ReadonlyMap<string, string>>,
): void {
  for (const { manifest, targetModule } of imports) {
    const table = owners.get(targetModule);
    if (!table) continue;
    const reExported = Object.fromEntries([...table].filter(([, owner]) => owner !== targetModule));
    if (Object.keys(reExported).length === 0) continue;
    (manifest.metadata as Record<string, unknown>).reExportedResources = reExported;
  }
}
