import { isExpansionSentinel } from "@telorun/templating";
import type { ResourceManifest } from "@telorun/sdk";
import { parseExportEntry } from "./export-entries.js";

/**
 * Re-export forwarding: the specs read off a library's dotted `exports.resources`
 * entries and the fixpoint that forwards each re-exported instance under the
 * re-exporting module.
 * `flatten-for-analyzer.ts` re-exports every name here.
 */

/** A re-export declared in a library's `exports.resources` as a dotted `Alias.Name`:
 *  module `module` re-exports the instance `name` reached through its own import
 *  aliased `alias`. */
export interface ReExportSpec {
  module: string;
  alias: string;
  name: string;
}

/** Extract re-export specs from a library doc's `exports.resources` — the dotted `Alias.Name`
 *  entries (bare-name locals are forwarded by the BFS instead). Shared by the CLI graph path
 *  and the editor's workspace projection so the two cannot drift. */
export function reExportSpecsFromExports(
  moduleName: string,
  exportsResources: readonly unknown[] | undefined,
): ReExportSpec[] {
  const specs: ReExportSpec[] = [];
  for (const entry of exportsResources ?? []) {
    if (typeof entry !== "string") continue;
    const { name, alias } = parseExportEntry(entry);
    if (!alias || alias === "Self") continue;
    specs.push({ module: moduleName, alias, name });
  }
  return specs;
}

/** Forward re-exported instances (`exports.resources: [!ref Alias.name]`) transitively so a
 *  consumer's `!ref Consumer.name` resolves in `resolveRefSentinels` (keyed by the RE-EXPORTING
 *  module). The owning instance is already forwarded under its own module; here we emit an
 *  additional copy stamped under each re-exporting module (a declaration behind `!if`/`!switch`
 *  is forwarded as its choice, see `reExportedChoice`). A fixpoint loop forwards chains of arbitrary depth (`app → api → domain → …`): each pass can
 *  resolve a re-export whose source was emitted in a prior pass. Graph-agnostic: `aliasToModule`
 *  maps `(module, alias)` to the imported module's name; `instancePaths` the import paths the
 *  re-exporting module's own instances are reached by, so a copy another module's instance of the
 *  same alias made is not taken. A `lifecycle: shared` source is one instance
 *  named by its module, so its copy is taken whatever path reaches the re-exporter. Mutates `result` in place. */
export function forwardReExportManifests(
  result: ResourceManifest[],
  specs: readonly ReExportSpec[],
  aliasToModule: (module: string, alias: string) => string | undefined,
  instancePaths?: (module: string) => readonly (readonly string[])[] | undefined,
  isShared?: (module: string) => boolean,
): void {
  // Index forwarded instances by `module\0name` (only re-export TARGETS are
  // forwarded) — one per module instance, where flatten forwarded one per import.
  const forwarded = new Map<string, ResourceManifest[]>();
  const add = (key: string, m: ResourceManifest) => forwarded.set(key, [...(forwarded.get(key) ?? []), m]);
  for (const m of result) {
    const meta = m.metadata as { module?: string; name?: string; forwardedExport?: boolean };
    if (meta?.forwardedExport && meta.module && meta.name) add(`${meta.module}\0${meta.name}`, m);
  }

  // Canonicalize an authored/forwarded kind to a scope-independent `<module>.<Kind>` using the
  // owning module's own import aliases. Idempotent: an already-canonical kind whose prefix isn't
  // an alias of `ownerModule` is returned unchanged, so re-exports of re-exports stay stable.
  const canonicalKind = (kind: string, ownerModule: string): string => {
    if (kind.startsWith("Self.")) return `${ownerModule}.${kind.slice("Self.".length)}`;
    const dot = kind.indexOf(".");
    if (dot <= 0) return kind;
    const target = aliasToModule(ownerModule, kind.slice(0, dot));
    return target ? `${target}.${kind.slice(dot + 1)}` : kind;
  };

  // Fixpoint — bounded by the number of specs (each can be satisfied at most once).
  for (let pass = 0; pass <= specs.length; pass++) {
    let added = false;
    for (const spec of specs) {
      const key = `${spec.module}\0${spec.name}`;
      if (forwarded.has(key)) continue;
      const sourceModule = aliasToModule(spec.module, spec.alias);
      if (!sourceModule) continue;
      const ownerPaths = instancePaths?.(spec.module);
      const sources = forwarded.get(`${sourceModule}\0${spec.name}`);
      if (!sources) continue; // source not forwarded yet — a later pass may satisfy it
      // A copy per instance of the re-exporting module: the source instance it
      // reaches through `spec.alias` is the one whose import path ends there.
      for (const src of sources) {
        const sourceMeta = src.metadata as {
          importPath?: readonly string[];
          reExport?: { importPath?: readonly string[] };
        };
        // A re-exported choice keeps its own stamps for deciding; the path its
        // instance is reached by is the re-export's.
        const sourcePath = sourceMeta.reExport ? sourceMeta.reExport.importPath : sourceMeta.importPath;
        // A shared source is one instance named by its module, so no alias or
        // owner path ends its path; an isolated one is taken only when its path
        // is `<own instance path>/<alias>`.
        let reached: readonly (readonly string[] | undefined)[];
        if (sourcePath && isShared?.(sourceModule)) {
          reached = [sourcePath.slice(0, -1)];
        } else {
          if (sourcePath && sourcePath[sourcePath.length - 1] !== spec.alias) continue;
          if (sourcePath && ownerPaths && !ownerPaths.some((own) => own.length === sourcePath.length - 1 && own.every((segment, i) => sourcePath[i] === segment))) continue;
          reached = [sourcePath ? sourcePath.slice(0, -1) : undefined];
        }
        for (const importPath of reached) {
          if (isExpansionSentinel(src)) {
            const manifest = reExportedChoice(src, spec, sourceModule, importPath, canonicalKind);
            result.push(manifest);
            add(key, manifest);
            added = true;
            continue;
          }
          const kind = canonicalKind(src.kind as string, sourceModule);
          const manifest: ResourceManifest = {
            ...src,
            kind,
            metadata: {
              ...src.metadata,
              name: spec.name,
              module: spec.module,
              forwardedExport: true,
              // The module that DECLARED it, whose scope its own references are
              // written in — a projection hop through the copy resolves there.
              declaringModule:
                (src.metadata as { declaringModule?: string }).declaringModule ?? sourceModule,
              ...(importPath ? { importPath } : {}),
            } as ResourceManifest["metadata"],
          };
          result.push(manifest);
          add(key, manifest);
          added = true;
        }
      }
    }
    if (!added) break;
  }
}

/**
 * A re-export of a declaration written behind `!if` / `!switch`. The copy stays
 * the source's own document — its module and import path decide the choice,
 * since its condition reads the declaring library's inputs through the import
 * that library was reached by — with each branch's kind made canonical, so the
 * chosen declaration needs no alias of the library. `metadata.reExport` carries
 * the stamps the expansion puts on the declaration it yields (`expandChoices`).
 */
function reExportedChoice(
  src: ResourceManifest,
  spec: ReExportSpec,
  sourceModule: string,
  importPath: readonly string[] | undefined,
  canonicalKind: (kind: string, ownerModule: string) => string,
): ResourceManifest {
  const meta = src.metadata as {
    declaringModule?: string;
    reExport?: { declaringModule: string; importPath?: readonly string[] };
  };
  const previous = meta.reExport;
  const canonicalBranches = (value: unknown): unknown => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    if (isExpansionSentinel(value)) {
      const out: Record<string, unknown> = { ...record };
      for (const key of ["then", "else", "default"]) if (key in out) out[key] = canonicalBranches(out[key]);
      const cases = out.cases;
      if (cases && typeof cases === "object" && !Array.isArray(cases)) {
        out.cases = Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, canonicalBranches(v)]));
      }
      return out;
    }
    return typeof record.kind === "string" ? { ...record, kind: canonicalKind(record.kind, sourceModule) } : value;
  };
  const body = previous ? src : (canonicalBranches(src) as ResourceManifest);
  return {
    ...body,
    metadata: {
      ...src.metadata,
      reExport: {
        name: spec.name,
        module: spec.module,
        declaringModule: previous?.declaringModule ?? meta.declaringModule ?? sourceModule,
        ...(importPath ? { importPath } : {}),
      },
    } as ResourceManifest["metadata"],
  };
}
