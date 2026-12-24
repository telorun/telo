import {
  nativeDirectoriesOf,
  parseLayerIndex,
  readBrowserEntries,
  readLibraryCandidates,
  readModuleSources,
  readNativeEntries,
  type ArtifactLayer,
  type BrowserEntry,
  type LibraryCandidate,
  type ModuleSources,
  type NativeDirectory,
  type NativeEntries,
} from "@telorun/analyzer";
import { defaultCustomTags } from "@telorun/templating";
import { parseAllDocuments, type Document } from "yaml";

/** `Telo.Builtins` owns a published built-in vocabulary archive the way a module
 *  doc owns a module: its root carries the identity a transport tags and
 *  annotates with, and the `layers:` index publish appends. No loader reads one
 *  as a module. */
const OWNER_KINDS = new Set(["Telo.Application", "Telo.Library", "Telo.Builtins"]);

/** Parse a manifest's YAML documents, tolerating its `!cel` / `!ref` tags. */
export function parseManifestDocs(text: string): Document[] {
  return parseAllDocuments(text, { customTags: defaultCustomTags() });
}

/** A parsed manifest's documents as text, the inverse of {@link parseManifestDocs}:
 *  a document after the first prints the `---` it was parsed with, so the texts
 *  are concatenated and a separator added here would be an empty document. */
export function serializeManifestDocs(docs: readonly Document[]): string {
  return docs.map((doc) => doc.toString()).join("");
}

/** The owner document of a manifest — the single `Telo.Application` /
 *  `Telo.Library` doc (or a `Telo.Builtins` root) that carries its identity,
 *  `files:` / `assets:`, and the published `layers:` index. The one place that selects it, shared by every
 *  reader/writer. */
export function findOwnerDoc(docs: readonly Document[]): Document | undefined {
  return docs.find((d) => {
    const kind = d.get("kind");
    return typeof kind === "string" && OWNER_KINDS.has(kind);
  });
}

/** The owner-doc fields the transports read: identity for the publish location,
 *  and payload markers for artifact fetch. */
export interface OwnerManifest {
  name?: string;
  version?: string;
  /** The published layer index, absent on an unpublished manifest. Parsed and
   *  validated through the analyzer's shared model, so a malformed index is a
   *  hard `LayerIndexError` rather than a silently ignored field. */
  layers?: ArtifactLayer[];
  /** Ordered `.gitignore`-style patterns the author claimed as the lazily
   *  materialized `assets` layer. */
  assetPatterns: string[];
  /** The entry points this module offers a sibling's controller bundle, one per
   *  format, each naming the bare specifier it is imported by. Empty for a module
   *  nothing imports the source of. */
  library: LibraryCandidate[];
  /** The ES modules this module ships for a browser, by specifier. A malformed
   *  entry is absent here and reported by the analyzer. */
  browser: BrowserEntry[];
  /** True when the owner doc declares a non-empty `files:` list. */
  declaresFiles: boolean;
  /** The `native:` block, read whole: an entry that cannot be read is a problem
   *  beside the entries rather than a dropped line, so a lookup that finds no
   *  entry can say why. */
  native: NativeEntries;
  /** The directories that block ships whole (`entry: directory`), one that has
   *  another problem included. */
  nativeDirectories: NativeDirectory[];
  /** The `sources:` block, which a published manifest no longer carries — only a
   *  source checkout has one to verify staged files against. */
  sources: ModuleSources;
  /** Descriptive provenance a transport projects into its backend's metadata
   *  (OCI annotations). Never used to address the artifact. */
  description?: string;
  repository?: string;
  license?: string;
  documentation?: string;
}

/** Read the owner doc's identity + payload fields from a manifest, parsing once
 *  (never regex-scraping). The single source both transports call for the
 *  module's name and version, its layer index, and payload detection. */
export function readOwnerManifest(text: string): OwnerManifest {
  return ownerManifestOf(findOwnerDoc(parseManifestDocs(text))?.toJSON());
}

/** {@link readOwnerManifest} over an owner document already in hand — the
 *  module doc of a loaded file's `manifests`, so a manifest the loader holds is
 *  not parsed a second time. */
export function ownerManifestOf(owner: unknown): OwnerManifest {
  const parsed = owner as
    | {
        metadata?: Record<string, unknown>;
        files?: unknown;
        assets?: unknown;
        layers?: unknown;
      }
    | undefined;
  const md = parsed?.metadata ?? {};
  const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
  const patterns = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : [];
  return {
    name: str(md.name),
    version: str(md.version),
    layers: parsed?.layers === undefined ? undefined : parseLayerIndex(parsed.layers),
    assetPatterns: patterns(parsed?.assets),
    // Malformed entries are dropped here and reported by the analyzer, which is
    // the surface that can point at the line. A dropped candidate leaves the
    // specifier unresolved at load, which fails loudly rather than silently.
    library: readLibraryCandidates(parsed).candidates,
    browser: readBrowserEntries(parsed).entries,
    declaresFiles: Array.isArray(parsed?.files) && parsed.files.length > 0,
    native: readNativeEntries(parsed),
    nativeDirectories: nativeDirectoriesOf(parsed),
    sources: readModuleSources(parsed),
    description: str(md.description),
    repository: str(md.repository),
    license: str(md.license),
    documentation: str(md.documentation),
  };
}
