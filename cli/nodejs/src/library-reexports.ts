import {
  exportReach,
  isModuleKind,
  kindDocumentIn,
  libraryReexports,
  markedImports,
  parseExportEntry,
  splitIntegrity,
  type LoadedGraph,
  type LoadedModule,
} from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";

/** One re-exported name of a library, with the module declaring it. */
export interface ReexportEntry {
  name: string;
  /** `kinds` for a kind, `resources` for a named shape or an instance. */
  list: "kinds" | "resources";
  owner: {
    /** The import's source as written, without version or integrity. */
    ref: string;
    name: string;
    version: string | null;
  };
}

type Lists = { kinds: string[]; resources: string[] };

const moduleDocOf = (mod: LoadedModule): ResourceManifest | null | undefined =>
  mod.owner.manifests.find((m) => m && isModuleKind(m.kind));

/** The `Alias.Name` entries a library's `exports` writes by hand, per list. */
function writtenEntries(doc: ResourceManifest | null | undefined): Lists {
  const exports = (doc as { exports?: Record<string, unknown> } | undefined)?.exports;
  const pick = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((e): e is string => typeof e === "string" && parseExportEntry(e).alias !== undefined)
      : [];
  return { kinds: pick(exports?.kinds), resources: pick(exports?.resources) };
}

/** Whether a library's `reexports` need its import closure: a marked import or a written `Alias.Name` entry. */
export function readsImportClosure(moduleDoc: unknown): boolean {
  if (!moduleDoc || (moduleDoc as { kind?: unknown }).kind !== "Telo.Library") return false;
  const written = writtenEntries(moduleDoc as ResourceManifest);
  return markedImports(moduleDoc).length > 0 || written.kinds.length + written.resources.length > 0;
}

/** `oci://host/repo@1.2.3#sha256-…` → `oci://host/repo`; a relative path stays as written. */
function refWithoutPin(source: string): string {
  const { base } = splitIntegrity(source);
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(base) ? base.replace(/@[^/@]+$/, "") : base;
}

/**
 * Every kind, shape and instance `library` re-exports — computed through its
 * marked imports or written as an `Alias.Name` entry — each with the module
 * declaring it. Kinds before resources, each by name. An entry whose declaring
 * module the loaded graph cannot reach throws: the report would otherwise lie.
 */
export function readLibraryReexports(graph: LoadedGraph): ReexportEntry[] {
  const library = graph.entry;
  const doc = moduleDocOf(library);
  const found = new Map<string, { list: "kinds" | "resources"; name: string; alias: string }>();
  const add = (list: "kinds" | "resources", name: string, alias: string) =>
    found.set(`${list}\0${name}`, { list, name, alias });
  for (const e of libraryReexports(graph, library).entries) add(e.list, e.name, e.alias);
  const written = writtenEntries(doc);
  for (const list of ["kinds", "resources"] as const) {
    for (const text of written[list]) {
      const parsed = parseExportEntry(text);
      if (parsed.alias && parsed.alias !== "Self") add(list, parsed.name, parsed.alias);
    }
  }

  const name = (doc?.metadata as { name?: string } | undefined)?.name ?? library.owner.source;
  return [...found.values()]
    .sort((a, b) => (a.list === b.list ? a.name.localeCompare(b.name) : a.list === "kinds" ? -1 : 1))
    .map((entry) => {
      const owner = declaringModule(graph, library, entry.list, entry.alias, entry.name);
      if (!owner) {
        throw new Error(
          `'${name}' re-exports '${entry.alias}.${entry.name}', but no module reachable through its import '${entry.alias}' declares '${entry.name}'.`,
        );
      }
      return { name: entry.name, list: entry.list, owner };
    });
}

/** The module declaring `name`, reached through `library`'s import `alias` and every hop that re-exports it. */
function declaringModule(
  graph: LoadedGraph,
  library: LoadedModule,
  list: "kinds" | "resources",
  alias: string,
  name: string,
): ReexportEntry["owner"] | undefined {
  let owner: LoadedModule | undefined;
  let via: { importer: LoadedModule; alias: string } | undefined;
  if (list === "kinds") {
    const found = kindDocumentIn(graph, library, `${alias}.${name}`);
    owner = found?.module;
    via = found?.via;
  } else {
    const reached = exportReach(graph, library, alias, name);
    owner = reached?.module;
    via = reached;
  }
  if (!owner || !via) return undefined;
  const edge = [via.importer.owner, ...via.importer.partials]
    .map((file) => graph.importEdges.get(file.source)?.get(via.alias))
    .find((e) => e !== undefined);
  const ownerName = moduleDocOf(owner)?.metadata?.name;
  if (!edge || typeof ownerName !== "string") return undefined;
  const version = (moduleDocOf(owner)?.metadata as { version?: unknown } | undefined)?.version;
  return {
    ref: refWithoutPin(edge.targetRef),
    name: ownerName,
    version: typeof version === "string" ? version : null,
  };
}
