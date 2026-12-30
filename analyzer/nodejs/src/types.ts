import type { HostVersions } from "./requires-block.js";

import type { ModuleDocuments } from "./module-documents.js";
/** Matches LSP DiagnosticSeverity values exactly.
 *  https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#diagnosticSeverity */
export const DiagnosticSeverity = {
  Error: 1,
  Warning: 2,
  Information: 3,
  Hint: 4,
} as const;
export type DiagnosticSeverity = (typeof DiagnosticSeverity)[keyof typeof DiagnosticSeverity];

/** Matches LSP DiagnosticTag values exactly.
 *  https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#diagnosticTag
 *
 *  Declared whole rather than trimmed to what Telo emits today, for the reason
 *  the severity ladder above is: it is someone else's closed vocabulary, and a
 *  partial copy of one is what drifts. `Unnecessary` (rendered faded) has an
 *  obvious future consumer in the unused-declaration checks. */
export const DiagnosticTag = {
  Unnecessary: 1,
  Deprecated: 2,
} as const;
export type DiagnosticTag = (typeof DiagnosticTag)[keyof typeof DiagnosticTag];

/** Default entry-point filename when a directory is given instead of a file. */
export const DEFAULT_MANIFEST_FILENAME = "telo.yaml";

export interface Position {
  /** 0-based line number */
  line: number;
  /** 0-based character offset */
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

/** Maps a dotted field path (e.g. "config.handler", "kind") to its source Range.
 *  Built from the YAML AST before conversion to plain objects, so positions reflect
 *  the actual text locations in the source file. */
export type PositionIndex = Map<string, Range>;

/** LSP-compatible Diagnostic shape. range is optional because parsed YAML may not carry
 *  position info when only the parsed object (not raw text) is available. */
/** A mechanically applicable repair, carried unchanged from whatever produced
 *  it (a templating engine, a kind-name suggestion) to every consumer: CLI
 *  JSON, IDE CodeActions, an agent applying it without re-deriving it from
 *  prose.
 *
 *  `replacement` is the **whole** value at the diagnostic's `path`, corrected —
 *  never a fragment — so applying it needs no knowledge of the language inside.
 *  There is deliberately no sub-range: carrying one beside a whole-value
 *  replacement gives the field two readings, and the minimal-edit reading
 *  (splice `replacement` at `range`) produces garbage because the two measure
 *  different strings.
 *
 *  One shape rather than one per producer: a `fix` field beside a
 *  `suggestedKind` field beside a CEL-specific one would leave every host
 *  wiring a separate action path for what is the same gesture.
 *
 *  `tag` makes the repair a TAGGED scalar — `!ref <replacement>`,
 *  `!cel "<replacement>"` or `!module-path <replacement>` — for a value that is
 *  wrong because it is untagged (a bare shape name, a bare reference, an
 *  untagged condition, a relative path at a host-path slot) — or wrongly tagged
 *  (a chain behind `!cel` where a `!path` is named). A node's tag sits outside
 *  the span a repair replaces, so whoever applies a tagged repair to a tagged
 *  value replaces the written tag with it (`fixSpanStart`, `yaml-source-edit.ts`). */
export interface DiagnosticFix {
  readonly replacement: string;
  readonly tag?: DiagnosticFixTag;
}

/** The YAML tags a repair may write. */
export type DiagnosticFixTag = "ref" | "cel" | "module-path" | "path";

const FIX_TAGS: ReadonlySet<string> = new Set<DiagnosticFixTag>(["ref", "cel", "module-path", "path"]);

/** The `data` stamp diagnostics carry. Loose by design — passes bolt their own
 *  keys on — but the fields every consumer reads are declared. */
export interface DiagnosticData {
  resource?: { kind: string; name: string };
  filePath?: string;
  /** Dotted path of the offending value within its resource. */
  path?: string;
  fix?: DiagnosticFix;
  [key: string]: unknown;
}

export interface AnalysisDiagnostic {
  range?: Range;
  severity?: DiagnosticSeverity;
  code?: string | number;
  /** e.g. "telo-analyzer" */
  source?: string;
  message: string;
  /** What KIND of thing this is, orthogonal to how loudly it asks to be dealt
   *  with. A deprecation is warning-grade *and* a deprecation; severity alone
   *  can only say the first, which is why an editor renders a deprecated symbol
   *  struck through rather than merely yellow. */
  tags?: DiagnosticTag[];
  /** Telo-specific extras such as { resource: { kind, name }, path } */
  data?: unknown;
}

/** Single reader for a diagnostic's fix, so no consumer re-derives the shape
 *  by hand-casting `data`. */
export function diagnosticFix(d: AnalysisDiagnostic): DiagnosticFix | undefined {
  const fix = (d.data as DiagnosticData | undefined)?.fix;
  if (!fix || typeof fix.replacement !== "string") return undefined;
  // A tag no writer knows cannot be applied as written, so it is no repair.
  if (fix.tag !== undefined && !FIX_TAGS.has(fix.tag)) return undefined;
  return fix;
}

/** Where in a published artifact a manifest was read from. */
export interface ManifestArtifact {
  /** The `sha256:<hex>` digest of the OCI manifest this read reached — for a
   *  moving tag, never the one another read of it reached. */
  readonly digest: string;
  /** The manifest's `/`-separated path in the artifact's manifest layer
   *  (`telo.yaml`, `chat/telo.yaml`). */
  readonly path: string;
}

/** What {@link ManifestSource.read} answers. */
export interface ManifestRead {
  text: string;
  /** The canonical URL the manifest was read from. */
  source: string;
  /** Present when the manifest came out of a published artifact. */
  artifact?: ManifestArtifact;
}

export interface ManifestSource {
  supports(url: string): boolean;
  read(url: string): Promise<ManifestRead>;
  resolveRelative(base: string, relative: string): string;

  /** Resolve a relative `imports:` source declared in the file `fromSource`
   *  names, when this source knows how imports inside that file resolve — a
   *  module it read out of an artifact, whose relative import may name a module
   *  shipped inside the same artifact. `undefined` leaves the import to the
   *  `resolveRelative` of the source serving `fromSource`. Asked of every source,
   *  the first answer wins. Optional. */
  resolveRelativeImport?(fromSource: string, relative: string): Promise<string | undefined>;

  /** Expand glob patterns relative to a base source. Returns sources in the same
   *  format as read().source — suitable to pass back into read() / resolveRelative().
   *  Optional — only filesystem-capable sources implement this. */
  expandGlob?(base: string, patterns: string[]): Promise<string[]>;

  /** Walk parent directories from fileUrl looking for the nearest telo.yaml.
   *  Returns the source in the same format as read().source, or null if none found.
   *  Optional — only filesystem-capable sources implement this. */
  resolveOwnerOf?(fileUrl: string): Promise<string | null>;

  /** What is at `relative`, resolved against the directory of the file `base`
   *  names: `directory` for a directory, `file` for anything else (links
   *  followed), `undefined` when nothing is there. Resolved by the source itself
   *  rather than through `resolveRelative`, which may map an extension-less path
   *  to its `telo.yaml`. Optional — only filesystem-capable sources implement
   *  this; without it a `!module-path` naming nothing, or the wrong kind of
   *  entry, is refused by the runtime alone. */
  entryAt?(base: string, relative: string): Promise<"file" | "directory" | undefined>;

  /** The first `length` bytes (fewer when the file is shorter) of the file at
   *  `relative`, resolved as `entryAt` resolves it, or `undefined` when no file is
   *  there. Optional, like `entryAt`; without it a module file's media type is
   *  judged by the runtime alone. */
  readHead?(base: string, relative: string, length: number): Promise<Uint8Array | undefined>;

  /** Where `relative`, resolved as `entryAt` resolves it, is on this host — for
   *  a message a reader acts on. Optional, like `entryAt`. */
  locate?(base: string, relative: string): string;

  /** The entry names of the directory at `relative`, resolved as `entryAt`
   *  resolves it, or `undefined` when there is no directory there. Optional —
   *  without it a missing file is reported with no suggestion. */
  listDirectory?(base: string, relative: string): Promise<string[] | undefined>;
}

export interface LoadOptions {
  /** When true, each YAML document is passed through the CEL precompiler before being
   *  returned. Every tagged CEL scalar (`!cel`, `!interpolate`, `!sql`) is replaced with a `CompiledValue` wrapper
   *  so the kernel can evaluate them at runtime. Leave unset (false) for static analysis —
   *  the analyzer works on raw strings and does not need compiled values. */
  compile?: boolean;
  /** When true, each module document's inline `imports:` map is desugared into
   *  synthetic `Telo.Import` manifests appended to the file's `manifests` /
   *  `positions` (the AST `documents` array is left raw). On for every resolved
   *  consumer — the kernel's analysis and runtime loads, and the analyzer — so
   *  inline imports participate in discovery, alias resolution, and execution.
   *  Off for the editor's round-trip view, which reads the raw `imports:` map and
   *  pairs manifests to YAML nodes by index. Folded into the file cache key so a
   *  desugared and a raw load of the same file never collide. */
  desugarImports?: boolean;
  /** When true, the loader's migration phase rewrites legacy spellings in each
   *  parsed document before anything else reads the tree. On for every resolved
   *  consumer — the kernel's analysis and runtime loads, `telo check`, the
   *  analyzer — so one rewrite serves the definition registry, the runtime and
   *  the editor's analysis alike.
   *
   *  **Off for a round-trip view.** The editor pairs manifests to YAML nodes by
   *  index and writes the pair back on save; migrating one half of that pair
   *  would silently change the author's file. `telo migrate` is likewise a raw
   *  consumer — it rewrites the YAML itself and must see the legacy spelling to
   *  find it. Folded into the file cache key so a migrated and a raw load of
   *  the same file never collide. */
  migrate?: boolean;
}

export interface LoaderInitOptions {
  /** Handlers for CEL stdlib functions (e.g. `sha256`). Analyzer-only callers may
   *  omit this and get throwing stubs; runtime callers (kernel) must supply real impls. */
  celHandlers?: import("./cel-environment.js").CelHandlers;
  /** Migration set for `LoadOptions.migrate` loads. Defaults to the analyzer's
   *  own `CORE_MIGRATIONS`. A host supplies its own once module-shipped entries
   *  are aggregated alongside the core ones. */
  migrations?: readonly import("./migrations/types.js").MigrationEntry[];
}

export interface AnalysisOptions {
  strictContexts?: boolean;
  /** Imported libraries' FULL document sets, for the zone stage's per-library
   *  export derivation — the flattened analysis view forwards only each
   *  library's export surface, never its internal dispatch chain. Collected
   *  from a LoadedGraph via `collectModuleDocuments`. Omitting it skips
   *  the derivation (the under-approximating direction — the runtime check
   *  remains the enforcement). */
  moduleDocuments?: ModuleDocuments[];
  /** What each child application the entry's resources run declares, by
   *  declaring file and source as written — collected from a LoadedGraph via
   *  `collectApplicationSources`. Omitting it leaves those resources' inputs
   *  unjudged against the child. */
  applicationSources?: import("./child-application.js").ApplicationSourceRecords;
  /** When true, `analyze()` runs the state-mutating setup (module identity /
   *  alias / definition registration plus `normalizeInlineResources`) but
   *  skips every diagnostic-producing pass — per-resource validation, the
   *  Library `env:` check, `validateExtends`, `validateKindImplementation`,
   *  and `validateThrowsCoverage`. Used by the kernel when a previous load
   *  has already stamped the manifest set as valid (by content hash), so
   *  the registry still gets populated without paying the validation walk
   *  on every cold start. The caller takes responsibility for the
   *  correctness guarantee — pass this only when something durable
   *  (on-disk stamp) attests that the manifests passed a real analyze
   *  pass at the same analyzer / kernel version. */
  skipValidation?: boolean;
  /** Versions of the HOST the analysis is being performed for, against which a
   *  module's `requires.host.*` ranges are checked.
   *
   *  Absent in a browser, where there is no host to speak for, and an axis with
   *  no supplied version is skipped rather than guessed. The kernel and the CLI
   *  supply it because they are the host. */
  hostVersions?: HostVersions;
  /** The configurations the analysis covers: a partial assignment in the
   *  `data.configurations` entry encoding (dimension key → JSON value; a
   *  need's presence `"present"` / `"absent"`; an input's absence `null`),
   *  each dimension it names narrowed to that one value before anything is
   *  judged. A dimension it leaves out holds every value; `{}` (or none) is
   *  every configuration. Labels are relative to what it keeps; a finding
   *  holding in none of those configurations, but in another one, is not
   *  reported, and one holding in no configuration at all still is. A key
   *  naming no dimension, or a value outside its domain, throws. */
  within?: Readonly<Record<string, unknown>>;
  /** Each loaded document's position table, in the loader's walk
   *  (`collectFilePositions`): where the analysis finds the place every finding
   *  is written, to report them in source order. In-memory manifests carry
   *  none, and their findings fall to the keys after the offset. */
  positions?: readonly import("./position-metadata.js").FilePositions[];
}

/** Pre-seeded state for incremental analysis. Passed to StaticAnalyzer.analyze() so it does
 *  not rebuild from scratch on every call. The provided instances are mutated — new definitions
 *  and aliases found in the analysed manifests are registered into them. A single context can
 *  be reused across successive analyze() calls and accumulates state over time, which is the
 *  intended pattern for browser editors (persistent state across edits) and the kernel (live
 *  registry updated as resources are registered at runtime). */
export interface AnalysisContext {
  aliases?: import("./alias-resolver.js").AliasResolver;
  definitions?: import("./definition-registry.js").DefinitionRegistry;
  /** Per-library alias resolvers keyed by the library's module name. Populated by
   *  the analyzer when imports are forwarded from inside imported libraries.
   *  Validators that resolve schema-side annotations (e.g. x-telo-schema-from
   *  pointing at an imported kind) consult the kind owner's scope here, since
   *  the consumer's aliases will not contain a library's private imports. */
  aliasesByModule?: Map<string, import("./alias-resolver.js").AliasResolver>;
}
