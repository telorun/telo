import type { CelEnvironment } from "@telorun/cel";
import type { ResourceManifest } from "@telorun/sdk";
import { buildCelEnvironment } from "./cel-environment.js";
import {
  applicationSourceCandidates,
  applicationSourceFieldOf,
} from "./application-source-slot.js";
import type {
  ApplicationSourceLoad,
  GraphLoadError,
  LoadedFile,
  LoadedGraph,
  LoadedModule,
  ParseError,
} from "./loaded-types.js";
import {
  BUILTIN_VOCABULARY_NOT_A_MODULE,
  builtinVocabularyImportMessage,
  isBuiltinVocabularyRoot,
} from "./builtin-vocabulary.js";
import { desugarLoadedFile } from "./inline-imports.js";
import { copyLoadedFile } from "./loaded-file-copy.js";
import {
  duplicateModuleTargetMessage,
  moduleDeclarationErrors,
  moduleDocumentKinds,
  partialGlobUnsupportedError,
  partialKindErrors,
  partialFailureReason,
  partialNotFoundError,
  withLoaderErrors,
} from "./module-declaration-refusals.js";
import { sourceFailureOf } from "./sources/source-failure.js";
import { isMalformedSchemedReference } from "./sources/module-reference.js";
import type { LoadedKindScope } from "./loaded-kind-scope.js";
import type { MigrationEntry } from "./migrations/types.js";
import { moduleCallNamesOfFile } from "./module-call-names.js";
import { metadataStampDiagnostics } from "./metadata-stamp-refusals.js";
import { collectLocalModuleFileDiagnostics } from "./module-file-existence.js";
import { isModuleKind } from "./module-kinds.js";
import { ParseCell, ParseRetention } from "./parse-cell.js";
import { parseLoadedFile } from "./parse-loaded-file.js";
import type { YamlParseCache } from "./yaml-parse-cache.js";
import { isLocalPathSource } from "./sources/local-path-ref.js";
import { readModuleGraph } from "./module-graph-read.js";
import { assignModuleIdentities } from "./module-identity.js";
import {
  isReservedKindPrefix,
  reservedImportAliasMessage,
  reservedLibraryNameMessage,
} from "./reserved-kind-prefix.js";
import {
  type AnalysisDiagnostic,
  DEFAULT_MANIFEST_FILENAME,
  DiagnosticSeverity,
  type LoadOptions,
  type LoaderInitOptions,
  type ManifestRead,
  type ManifestSource,
} from "./types.js";

/** Project every file's YAML `parseErrors` into fatal Error diagnostics. Each
 *  carries `data.filePath` so `findPositions` routes it to the failing file. */
function collectParseDiagnostics(
  modules: ReadonlyMap<string, LoadedModule>,
): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const mod of modules.values()) {
    for (const file of [mod.owner, ...mod.partials]) {
      for (const err of file.parseErrors) diagnostics.push(parseErrorDiagnostic(file, err));
    }
  }
  return diagnostics;
}

/** `err`, a refusal of `file` read as one file, as the diagnostic reporting it. */
export function parseErrorDiagnostic(file: LoadedFile, err: ParseError): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: err.code ?? "MANIFEST_PARSE_FAILED",
    source: "telo-analyzer",
    message: err.message,
    range: err.range,
    data: { filePath: file.source, ...(err.path !== undefined ? { path: err.path } : {}) },
  };
}

/** Rewrite always, report locally. Every file in the graph was migrated, but a
 *  published dependency's manifest is not the consumer's to fix and its author
 *  is the only person who can — so only the entry module's own files (owner +
 *  its `include:` partials) report. Same rule `X_TELO_REF_UNRESOLVED` follows. */
function collectMigrationDiagnostics(entry: LoadedModule): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const file of [entry.owner, ...entry.partials]) {
    diagnostics.push(...file.migrations.diagnostics);
  }
  return diagnostics;
}

/** The identity an import target contributes to its importer, or the reason it
 *  contributes none.
 *
 *  Every way an import can be unusable answers here, in one place and without
 *  throwing: the target is an application, it carries no library document at
 *  all, or it carries one that never names itself. A name is not decoration —
 *  it is the kind prefix every `Alias.Kind` in the importer resolves through —
 *  so a target that has none is as unusable as one that was never fetched, and
 *  is reported the same way rather than left to surface later as an invented
 *  module nobody declared. Judged inside `loadImportTarget`, the per-import
 *  load step. */
type ImportTargetIdentity =
  | { name: string; namespace: string | null }
  | { unusable: string };

export type ImportTargetRefusal = {
  unusable: string;
  reason: "unusable-target" | "reserved-prefix";
};

export function importTargetIdentity(
  target: LoadedModule,
  importSource: string,
): { name: string; namespace: string | null } | ImportTargetRefusal {
  const identity = libraryIdentity(target, importSource);
  if ("unusable" in identity) return { ...identity, reason: "unusable-target" };
  if (isReservedKindPrefix(identity.name)) {
    return { unusable: reservedLibraryNameMessage(importSource, identity.name), reason: "reserved-prefix" };
  }
  return identity;
}

function libraryIdentity(target: LoadedModule, importSource: string): ImportTargetIdentity {
  // The built-in vocabulary is a document every released runtime refuses to
  // import; this one says what it is and what to write instead.
  const first = target.owner.manifests[0];
  if (isBuiltinVocabularyRoot(first)) {
    return {
      unusable: builtinVocabularyImportMessage(
        importSource,
        (first?.metadata as { version?: unknown } | undefined)?.version,
      ),
    };
  }

  // A file holding several module documents is refused at the file itself
  // (`MODULE_DECLARATION_DUPLICATE`); no import may take one of them for it.
  const moduleKinds = moduleDocumentKinds(target.owner);
  if (moduleKinds.length > 1) return { unusable: duplicateModuleTargetMessage(moduleKinds) };

  const library = target.owner.manifests.find((m) => m?.kind === "Telo.Library");
  const application = target.owner.manifests.find((m) => m?.kind === "Telo.Application");
  const name = library?.metadata?.name;
  const named = typeof name === "string" && name !== "";

  // A file that does not parse is not what its author wrote: that it holds no
  // library, or one without a name, says nothing until it does.
  // An application that was read and no library is the wrong target whether or not it parses.
  const unparsed =
    named || (application && !library) ? undefined : target.owner.parseErrors.find((error) => error.code === undefined);
  if (unparsed) {
    const at = unparsed.range?.start;
    const place = at ? `, line ${at.line + 1}, column ${at.character + 1}` : "";
    return {
      unusable:
        `Telo.Import target '${importSource}' names no library until it parses: ` +
        `${target.owner.source}${place}: ${unparsed.message}`,
    };
  }

  if (!library && application) {
    return {
      unusable:
        `Telo.Import target '${importSource}' is a Telo.Application. ` +
        `Only Telo.Library modules may be imported. Applications are run directly, not imported. ` +
        `Point this import at a library, or drop it and run that application on its own.`,
    };
  }

  if (!library) {
    const kinds = target.owner.manifests
      .map((m) => m?.kind)
      .filter((k): k is string => typeof k === "string");
    const detail = kinds.length
      ? `Fetched ${target.owner.manifests.length} document(s) with kinds [${kinds.join(", ")}].`
      : `Fetched manifest contained no recognizable Telo documents — check that the source ` +
        `serves a Telo.Library manifest and not an upstream error page.`;
    return {
      unusable:
        `Telo.Import target '${importSource}' did not resolve to a Telo.Library. ` +
        `Fetched from: ${target.owner.source}. ${detail}`,
    };
  }

  if (!named) {
    return {
      unusable:
        `Telo.Import target '${importSource}' resolved to a Telo.Library that declares no ` +
        `'metadata.name'. Fetched from: ${target.owner.source}. A library's name is the kind ` +
        `prefix its importers reference, so it cannot be imported until the target declares one.`,
    };
  }

  const namespace = (library.metadata as { namespace?: string | null } | undefined)?.namespace;
  return { name, namespace: typeof namespace === "string" ? namespace : null };
}

/** No registered source reads `url`. */
function noSourceFor(url: string): Error {
  return new Error(`No source found for: ${url}`);
}

/** One import declaration, as the per-import load step reads it. */
export interface ImportRequest {
  /** The file declaring the import. */
  fromSource: string;
  /** The source exactly as authored. */
  source: string;
  /** Its `imports:` key, or a scope member's name; absent for an import the
   *  kernel loads with no name in hand, whose alias is guarded where it is
   *  registered. */
  alias?: string;
  /** Line of the declaring `Telo.Import` document. */
  sourceLine?: number;
}

/** How a host resolves and reads an import target. */
export interface ImportTargetPort {
  resolve(fromSource: string, source: string): string | Promise<string>;
  load(resolvedUrl: string): Promise<LoadedModule>;
}

export type ImportTargetLoad =
  | {
      resolvedUrl: string;
      module: LoadedModule;
      identity: { name: string; namespace: string | null };
    }
  | {
      failure: GraphLoadError;
      /** The module obtained, for a target refused once it was read. */
      refused?: LoadedModule;
    };

/**
 * The per-import load step: the reserved-alias check, resolution, the load and
 * the target's identity, each failure returned as the graph load error it is.
 * The graph walk runs it for every import it reaches, and the kernel for an
 * import the walk never reaches, so one source is read, and refused, one way.
 */
export async function loadImportTarget(
  request: ImportRequest,
  port: ImportTargetPort,
): Promise<ImportTargetLoad> {
  const { fromSource, source, alias, sourceLine } = request;
  const failure = (
    url: string,
    error: Error,
    reason?: GraphLoadError["reason"],
    stampLine = true,
  ): { failure: GraphLoadError } => {
    const sourceFailure = sourceFailureOf(error)?.sourceFailure;
    if (stampLine && sourceLine !== undefined) {
      (error as { sourceLine?: number }).sourceLine = sourceLine;
    }
    return {
      failure: {
        url,
        source,
        fromSource,
        ...(alias !== undefined ? { alias } : {}),
        ...(sourceLine !== undefined ? { sourceLine } : {}),
        ...(reason ? { reason } : {}),
        ...(sourceFailure ? { sourceFailure } : {}),
        error,
      },
    };
  };

  // Refused before the target is fetched: the alias alone decides it, and an
  // edge registered under it would replace `Telo.` or `Self.`.
  if (alias !== undefined && isReservedKindPrefix(alias)) {
    return failure(source, new Error(reservedImportAliasMessage(alias)), "reserved-prefix");
  }

  // Refused before any source is asked: a reference its scheme's grammar refuses
  // names no module, so nothing could be obtained for it.
  if (isMalformedSchemedReference(source)) {
    return failure(source, noSourceFor(source), undefined, false);
  }

  let resolvedUrl: string;
  try {
    resolvedUrl = await port.resolve(fromSource, source);
  } catch (err) {
    return failure(source, err instanceof Error ? err : new Error(String(err)), undefined, false);
  }

  let module: LoadedModule;
  try {
    module = await port.load(resolvedUrl);
  } catch (err) {
    return failure(resolvedUrl, err instanceof Error ? err : new Error(String(err)));
  }

  // Judged per IMPORT rather than per distinct target: an import pointing at a
  // module something else already reached (the entry application above all)
  // would otherwise skip the check and register a nameless edge. An unusable
  // target is recorded exactly like an unfetchable one, so no consumer has to
  // know the difference between the two ways an import can fail.
  const identity = importTargetIdentity(module, source);
  if ("unusable" in identity) {
    return { ...failure(module.owner.source, new Error(identity.unusable), identity.reason), refused: module };
  }
  return { resolvedUrl, module, identity };
}

/** The refusal of an entry file whose first document is the built-in vocabulary
 *  archive: one `UNDEFINED_KIND` at its `kind:` line, since `Telo.Builtins` is
 *  registered nowhere. */
function builtinVocabularyEntryRefusal(file: LoadedFile): AnalysisDiagnostic | undefined {
  if (!isBuiltinVocabularyRoot(file.manifests[0])) return undefined;
  const range = file.positions[0]?.positionIndex.get("kind");
  return {
    severity: DiagnosticSeverity.Error,
    code: "UNDEFINED_KIND",
    source: "telo-analyzer",
    message: BUILTIN_VOCABULARY_NOT_A_MODULE,
    ...(range ? { range } : {}),
    data: { filePath: file.source },
  };
}

/** File cache variant tags: compile (c/r) × desugarImports (d/n) × migrate
 *  (m/x), plus the inherited CEL call names a partial compiles with. A desugared
 *  and a raw load of the same file are distinct entries so neither sees the
 *  wrong manifest tree, and the migration axis is there for the same reason —
 *  the editor's round-trip view and `telo migrate` must see the author's
 *  spelling, everything else the current one.
 *
 *  The name axis is OPEN, so the variants are no longer an enumerable set:
 *  `forget` and `findCachedRead` locate a source's entries by the LoadedFile
 *  they hold rather than by rebuilding every key. */
function variantKey(options?: LoadOptions, moduleNames?: ReadonlySet<string>): string {
  return `${options?.compile ? "c" : "r"}${options?.desugarImports ? "d" : "n"}${
    options?.migrate ? "m" : "x"
  }${inheritedNamesKey(moduleNames)}`;
}

/** The inherited-name half of a cache key.
 *
 *  A partial compiles with the names of the module that INCLUDED it, so the same
 *  file included by two modules with different `imports:` compiles to two
 *  different programs — one where `Billing.f(x)` is a module call and one where
 *  it is a method call on an unknown receiver. Keying only on the URL would
 *  serve the first module's compilation to the second. Sorted, so a declaration
 *  order change is not a second entry.
 *
 *  Empty for every file that derives its own names (an owner), which is what
 *  keeps the existing eight variants exactly as they were. */
function inheritedNamesKey(moduleNames?: ReadonlySet<string>): string {
  return moduleNames === undefined || moduleNames.size === 0
    ? ""
    : `|${[...moduleNames].sort().join(",")}`;
}

export class Loader {
  /** LoadedFile cache keyed by `${compile ? "compiled" : "raw"}:${source}`.
   *  Same dual-keying as the legacy ResourceManifest[] cache: a compile-mode
   *  caller (kernel) and a raw-mode caller (analyzer/editor) on the same file
   *  get distinct entries, so neither sees the wrong manifest tree. */
  private readonly fileCache = new Map<string, LoadedFile>();

  /** One YAML parse per canonical source, shared by every variant of it. The
   *  load phase reads a module raw and an import reads it again compiled; the
   *  variants differ only in what runs AFTER the parse, and the parse is most
   *  of the cost. Checked against the text so a changed file parses again. */
  private readonly parseCells = new Map<string, ParseCell>();
  private readonly parses = new ParseRetention();

  /** requestUrl → canonical `source`. Lets `loadFile` skip the source read
   *  when a URL it has already canonicalised is requested again — kernel
   *  load → boot and the import-controller each ask the loader for the same
   *  modules. Without this fast path every duplicate request re-runs the
   *  source's `read()` (a `fetch` for `HttpSource`, a disk read for
   *  `LocalFileSource`). */
  private readonly urlToSource = new Map<string, string>();

  protected sources: ManifestSource[];
  private readonly celEnv: CelEnvironment;
  private readonly migrations?: readonly MigrationEntry[];

  /** Sources are resolved in order — the first whose `supports(url)` matches
   *  wins. The caller (composition root) decides which concrete sources exist
   *  and supplies them; `defaultSources()` bundles the browser-safe built-ins
   *  (HTTP) for the common case. `register()` prepends a source at runtime. */
  constructor(sources: ManifestSource[] = [], options: LoaderInitOptions = {}) {
    this.sources = [...sources];
    this.celEnv = buildCelEnvironment(options.celHandlers);
    this.migrations = options.migrations;
  }

  /** Restore YAML parses from `cache` instead of parsing, and record the ones
   *  it lacks. Applies to every file read after the call. */
  setParseCache(cache: YamlParseCache | undefined): void {
    this.parses.cache = cache;
  }

  /** Keep every YAML tree and position table read from now on, as a new Loader
   *  does until {@link releaseParses}. */
  holdParses(): void {
    this.parses.hold();
  }

  /** Let go of every YAML tree and position table read so far, in every file
   *  this Loader handed out: one read afterwards is derived from that file's own
   *  text again, whatever the file on disk has become. For a host that has
   *  finished loading and reads positions only to say where something failed. */
  releaseParses(): void {
    this.parses.release();
  }

  register(source: ManifestSource): this {
    this.sources.unshift(source);
    return this;
  }

  private pick(url: string): ManifestSource {
    const s = this.sources.find((s) => s.supports(url));
    if (!s) throw noSourceFor(url);
    return s;
  }

  async resolveEntryPoint(url: string): Promise<string> {
    // Route through `loadFile` so the resolved source URL and parsed
    // entry are populated in `urlToSource` + `fileCache` in one read.
    // Callers (kernel.load) immediately call `loadGraph(entryUrl)`
    // afterwards — without this priming, the entry file would be read
    // twice (twice over the network for `HttpSource`).
    const file = await this.loadFile(url);
    return file.source;
  }

  /** Returns the canonical source URL the loader has already mapped `url`
   *  to during a prior `loadFile`/`loadModule`/`loadGraph` call, or
   *  `undefined` when the URL has not been seen. Callers use it to test
   *  set-membership against a previous graph walk's modules without
   *  triggering an extra source read. */
  canonicalize(url: string): string | undefined {
    return this.urlToSource.get(url);
  }

  /** Drop every memo for `url` so the next `loadFile` reads it from the source
   *  chain again — the parsed file in each variant, plus every request URL that
   *  canonicalised to it (a module reached under several refs must not stay
   *  reachable through one of them).
   *
   *  `loadFile`'s fast path assumes a file's contents do not change under a
   *  single Loader, which holds until something invalidates one deliberately:
   *  `telo check` dropping a manifest whose upstream tag has moved, and watch
   *  mode when it returns. Without this the only way to un-cache one file is to
   *  discard the whole Loader, taking every unrelated file's memo with it. */
  forget(url: string): void {
    const source = this.urlToSource.get(url) ?? url;
    for (const [requestUrl, canonical] of this.urlToSource) {
      if (canonical === source) this.urlToSource.delete(requestUrl);
    }
    for (const [key, file] of this.fileCache) {
      if (file.source === source) this.fileCache.delete(key);
    }
    this.parseCells.delete(source);
  }

  // --- New API: returns LoadedFile / LoadedModule / LoadedGraph ----------

  /** Read one file via the source chain and parse it into a LoadedFile.
   *  The result is shared with `Loader.fileCache`. Callers that want a
   *  private mutable copy must call `parseLoadedFile` directly with the
   *  LoadedFile's `text`.
   *
   *  `moduleNames` is the INCLUDING module's CEL call names and belongs to
   *  `loadModule`'s walk over an `include:` list — a partial has no module doc
   *  of its own to derive them from. A file loaded on its own derives its own,
   *  so every other caller omits it. */
  async loadFile(
    url: string,
    options?: LoadOptions,
    moduleNames?: ReadonlySet<string>,
  ): Promise<LoadedFile> {
    const variant = variantKey(options, moduleNames);
    const knownSource = this.urlToSource.get(url);
    if (knownSource) {
      const cached = this.fileCache.get(`${variant}:${knownSource}`);
      if (cached) return cached;
      // Another variant of this source is cached — reparse from what it read
      // instead of re-reading the source.
      const variantRead = this.findCachedRead(knownSource);
      if (variantRead) {
        const reparsed = this.parseAndMaybeDesugar(variantRead, url, options, moduleNames);
        this.fileCache.set(`${variant}:${knownSource}`, reparsed);
        return reparsed;
      }
    }

    const read = await this.pick(url).read(url);
    const { text, source } = read;
    this.urlToSource.set(url, source);
    // Also map the canonical source to itself so subsequent `loadFile`
    // calls that already received a canonical URL — `kernel.load` passes
    // the result of `resolveEntryPoint` to `loadGraph`, which then asks
    // for that exact URL — hit the urlToSource fast path instead of
    // falling through to a redundant `pick(url).read(url)`.
    this.urlToSource.set(source, source);
    const cacheKey = `${variant}:${source}`;
    const cached = this.fileCache.get(cacheKey);
    if (cached && cached.text === text) return cached;

    const loaded = this.parseAndMaybeDesugar(read, url, options, moduleNames);
    this.fileCache.set(cacheKey, loaded);
    return loaded;
  }

  /** Parse what a source read into a LoadedFile, then desugar inline `imports:` when the
   *  caller opted in. Desugaring lives here, not in the pure `parseLoadedFile`,
   *  so round-trip consumers (the editor) keep a raw manifest/AST/position
   *  triple they can pair by index; only resolved consumers that pass
   *  `desugarImports` see synthetic Telo.Import manifests.
 *
 *  The migration phase runs inside `parseLoadedFile`, i.e. before desugaring —
 *  a rule must only ever match author-written nodes, and the position is what
 *  makes that structural rather than a convention. Nothing needs the later
 *  position: the `imports:` map is read straight off the module manifest and is
 *  equally available before desugaring. */
  private parseAndMaybeDesugar(
    { text, source, artifact }: ManifestRead,
    requestedUrl: string,
    options?: LoadOptions,
    moduleNames?: ReadonlySet<string>,
  ): LoadedFile {
    let cell = this.parseCells.get(source);
    if (cell?.text !== text) {
      cell = new ParseCell(source, text, this.parses);
      this.parseCells.set(source, cell);
    }
    const parsed = parseLoadedFile(
      source,
      requestedUrl,
      text,
      {
        compile: options?.compile,
        celEnv: this.celEnv,
        migrate: options?.migrate,
        migrations: this.migrations,
        moduleNames,
      },
      cell,
    );
    const loaded = artifact ? copyLoadedFile(parsed, { artifact }) : parsed;
    return options?.desugarImports ? desugarLoadedFile(loaded) : loaded;
  }

  /** What any already-cached variant of `source` was read as, so a cache miss on
   *  one (compile, desugar, inherited names) variant reparses without a second
   *  source read. */
  private findCachedRead(source: string): ManifestRead | undefined {
    for (const file of this.fileCache.values()) {
      if (file.source === source) return file;
    }
    return undefined;
  }

  /** Load an owner file plus every partial reachable through its `include:`
   *  list. Globs are expanded via the owning source's `expandGlob`. The
   *  partials list is empty when the owner declares no `include:`.
   *
   *  What the loader refuses about the files themselves is a coded parse error
   *  on the file that writes it, held back as a parse failure is: the owner's
   *  module-declaration rule, an `include:` glob its source cannot expand or a
   *  partial it cannot read (on the owner), and a module-only kind in a partial. */
  async loadModule(url: string, options?: LoadOptions): Promise<LoadedModule> {
    const loadedOwner = await this.loadFile(url, options);
    const ownerErrors: ParseError[] = [...moduleDeclarationErrors(loadedOwner)];

    const moduleIndex = loadedOwner.manifests.findIndex((m) => m && isModuleKind(m.kind));
    const moduleManifest = moduleIndex >= 0 ? loadedOwner.manifests[moduleIndex] : undefined;
    // An entry that is not a string — an expansion tag, which the parse refused
    // (`loader-expansion-refusals.ts`) — names no file.
    const included = (moduleManifest as { include?: unknown } | undefined)?.include;
    const entries = Array.isArray(included)
      ? included.flatMap((pattern, index) => (typeof pattern === "string" ? [{ pattern, index }] : []))
      : [];

    if (entries.length === 0) return { owner: withLoaderErrors(loadedOwner, ownerErrors), partials: [] };

    const positions = loadedOwner.positions[moduleIndex]?.positionIndex;
    const rangeOf = (index: number | undefined) =>
      index === undefined ? positions?.get("include") : positions?.get(`include[${index}]`);
    const picked = this.pick(loadedOwner.source);
    const includedFiles = await this.resolveIncludes(loadedOwner.source, entries, picked);
    for (const glob of includedFiles.unexpanded) {
      ownerErrors.push(partialGlobUnsupportedError(glob.pattern, moduleIndex, rangeOf(glob.index)));
    }
    // A partial's CEL is written in the INCLUDING module's scope, so it compiles
    // with that module's call names — the owner's `imports:` keys, `Self`, its
    // `metadata.name` and `Telo`. Derived from the owner alone: a partial may
    // declare no module doc, no import and no definition.
    const moduleNames = moduleCallNamesOfFile(loadedOwner.manifests);
    const partials: LoadedFile[] = [];
    for (const { url: includedUrl, entry } of includedFiles.files) {
      let partial: LoadedFile;
      try {
        partial = await this.loadFile(includedUrl, options, moduleNames);
      } catch (err) {
        const failure = sourceFailureOf(err);
        if (!failure) throw err;
        ownerErrors.push(
          partialNotFoundError(entry?.pattern ?? includedUrl, partialFailureReason(failure), moduleIndex, rangeOf(entry?.index)),
        );
        continue;
      }
      partials.push(withLoaderErrors(partial, partialKindErrors(partial)));
    }

    return { owner: withLoaderErrors(loadedOwner, ownerErrors), partials };
  }

  /** Load a module and every transitively-imported library. Returns the full
   *  LoadedGraph: `entry`, `modules` keyed by canonical source — the version of
   *  each module the entry loads, whatever else was read in `unloaded` — and
   *  `importEdges` mapping each importing file's PascalCase aliases to their
   *  target's canonical source. */
  /** `entry` is a URL, or the entry module where the caller has read it, under the same options. */
  async loadGraph(entry: string | LoadedModule, options?: LoadOptions): Promise<LoadedGraph> {
    return this.loadGraphWith(entry, options, true);
  }

  /** `loadGraph`, following the entry's child applications only when asked: a
   *  child's graph is loaded for its declarations, never for children of its own. */
  private async loadGraphWith(
    entryOrUrl: string | LoadedModule,
    options: LoadOptions | undefined,
    followApplications: boolean,
  ): Promise<LoadedGraph> {
    const entry = typeof entryOrUrl === "string" ? await this.loadModule(entryOrUrl, options) : entryOrUrl;
    const rootSource = entry.owner.source;

    // The built-in vocabulary is read, never run or checked as a module: the
    // whole file is refused with one diagnostic, and nothing it holds is walked.
    const refusal = builtinVocabularyEntryRefusal(entry.owner);
    if (refusal) {
      const modules = new Map([[rootSource, entry]]);
      return {
        rootSource,
        entry,
        modules,
        importEdges: new Map(),
        overrides: new Map(),
        migrate: options?.migrate === true,
        migrationDiagnostics: [],
        versionDiagnostics: [],
        moduleFileDiagnostics: [],
        metadataDiagnostics: [],
        parseDiagnostics: [...collectParseDiagnostics(modules), refusal],
        errors: [],
        applicationSources: new Map(),
      };
    }

    const readTarget = (request: ImportRequest, read: Map<string, LoadedModule>) =>
      loadImportTarget(request, {
        resolve: (from, source) => this.resolveImportUrl(from, source),
        load: async (url) => {
          const known = read.get(url);
          if (known) return known;
          const target = await this.loadModule(url, options);
          const loaded = read.get(target.owner.source) ?? target;
          read.set(target.owner.source, loaded);
          return loaded;
        },
      });
    const { modules, importEdges, scopedImportEdges, unloaded, overrides, versionDiagnostics, errors, reported } =
      await readModuleGraph(entry, readTarget);
    // Every edge names its target by the identity assigned to it.
    const moduleIdentities = await assignModuleIdentities({ rootSource, modules, overrides });
    for (const edges of [...importEdges.values(), ...scopedImportEdges.values()]) {
      for (const edge of edges.values()) {
        const identity = moduleIdentities.identityOf(edge.targetSource);
        if (identity === undefined) throw new Error(`No module identity was assigned to import target '${edge.targetSource}'.`);
        edge.targetModule = identity;
      }
    }

    return {
      rootSource,
      entry,
      modules,
      importEdges,
      scopedImportEdges,
      unloaded,
      overrides,
      moduleIdentities,
      migrate: options?.migrate === true,
      migrationDiagnostics: collectMigrationDiagnostics(entry),
      versionDiagnostics,
      moduleFileDiagnostics: await collectLocalModuleFileDiagnostics(
        entry,
        modules,
        importEdges,
        (url) => this.sources.find((s) => s.supports(url)),
      ),
      metadataDiagnostics: metadataStampDiagnostics({ entry, modules, importEdges, scopedImportEdges }),
      parseDiagnostics: collectParseDiagnostics(reported),
      errors,
      applicationSources: followApplications
        ? await this.loadApplicationSources([entry], { modules, importEdges }, options)
        : new Map(),
      moduleApplicationSources: followApplications
        ? await this.loadApplicationSources(
            [...modules.values()].filter((mod) => mod !== entry),
            { modules, importEdges },
            options,
          )
        : new Map(),
    };
  }

  /** Every child application a resource of `owners`' own files names at an
   *  annotated field, by declaring file and source as written — each resource's
   *  kind resolved through its own module's import edges. */
  private async loadApplicationSources(
    owners: readonly LoadedModule[],
    graph: LoadedKindScope,
    options: LoadOptions | undefined,
  ): Promise<Map<string, Map<string, ApplicationSourceLoad>>> {
    const out = new Map<string, Map<string, ApplicationSourceLoad>>();
    for (const owner of owners) {
      const fields = new Map<string, string | undefined>();
      const fieldOf = (kind: string): string | undefined => {
        if (!fields.has(kind)) fields.set(kind, applicationSourceFieldOf(graph, owner, kind));
        return fields.get(kind);
      };
      for (const file of [owner.owner, ...owner.partials]) {
        const sources = applicationSourceCandidates(file.manifests, fieldOf);
        if (sources.size === 0) continue;
        const loads = new Map<string, ApplicationSourceLoad>();
        for (const source of sources) {
          loads.set(source, await this.loadApplicationSource(file.source, source, options));
        }
        out.set(file.source, loads);
      }
    }
    return out;
  }

  /** One child application: resolved like an import's source, loaded with its
   *  imports, and refused unless its module document is a `Telo.Application`. */
  private async loadApplicationSource(
    fromSource: string,
    source: string,
    options: LoadOptions | undefined,
  ): Promise<ApplicationSourceLoad> {
    const failure = (
      url: string,
      error: unknown,
      reason?: GraphLoadError["reason"],
    ): ApplicationSourceLoad => ({
      failure: {
        url,
        source,
        fromSource,
        ...(reason ? { reason } : {}),
        error: error instanceof Error ? error : new Error(String(error)),
      },
    });
    let url: string;
    try {
      url = await this.resolveImportUrl(fromSource, source);
    } catch (err) {
      return failure(source, err);
    }
    let graph: LoadedGraph;
    try {
      graph = await this.loadGraphWith(url, options, false);
    } catch (err) {
      return failure(url, err);
    }
    const manifests = graph.entry.owner.manifests;
    const moduleDoc = manifests.find((m) => m && isModuleKind(m.kind));
    if (isBuiltinVocabularyRoot(manifests[0])) {
      return failure(
        graph.rootSource,
        new Error(`it is the built-in vocabulary archive, which is read, never run.`),
        "unusable-target",
      );
    }
    if (moduleDoc?.kind !== "Telo.Application") {
      return failure(
        graph.rootSource,
        new Error(
          moduleDoc
            ? `it is a ${moduleDoc.kind}, which is imported, never run. Name the source of a ` +
                `Telo.Application.`
            : `it holds no Telo.Application document. Fetched from: ${graph.rootSource}.`,
        ),
        "unusable-target",
      );
    }
    return { graph };
  }

  /** Resolve an `import` URL against the file it appears in. Relative /
   *  absolute-path forms run through the owning `ManifestSource`'s
   *  `resolveRelative`; scheme-qualified refs and full URLs pass through
   *  unchanged. Exposed so the import-controller (and any other
   *  caller-side resolver) lands on the *exact same* canonical URL the
   *  loader used when walking the entry graph — divergent resolution
   *  would silently break optimizations like `canonicalize()`-keyed
   *  cache hits whenever a non-trivial `ManifestSource.resolveRelative`
   *  is in play.
   *
   *  A source that knows how imports inside `fromSource` resolve answers first
   *  (`ManifestSource.resolveRelativeImport`): a module read out of an artifact
   *  may import a module shipped inside that artifact, which no path rule over
   *  the file's own location can name. */
  async resolveImportUrl(fromSource: string, importSource: string): Promise<string> {
    if (!isLocalPathSource(importSource)) return importSource;
    for (const source of this.sources) {
      const resolved = await source.resolveRelativeImport?.(fromSource, importSource);
      if (resolved !== undefined) return resolved;
    }
    return this.pick(fromSource).resolveRelative(fromSource, importSource);
  }

  /** The files an `include:` list names, each with the entry naming it when one
   *  does by path — a file a glob reached has none — and the glob entries the
   *  source cannot expand, which name no file. A path entry the expansion did not
   *  reach keeps its own read, so a missing one is refused beside a glob as it is
   *  alone; a `!` entry beside a glob is an exclusion, never a path. */
  private async resolveIncludes(
    ownerSource: string,
    entries: { pattern: string; index: number }[],
    source: ManifestSource,
  ): Promise<{
    files: { url: string; entry?: { pattern: string; index: number } }[];
    unexpanded: { pattern: string; index: number }[];
  }> {
    const isGlob = (pattern: string) => /[*?{}\[\]]/.test(pattern);
    const byUrl = new Map<string, { pattern: string; index: number }>();
    for (const entry of entries) {
      if (isGlob(entry.pattern)) continue;
      const url = source.resolveRelative(ownerSource, entry.pattern);
      if (!byUrl.has(url)) byUrl.set(url, entry);
    }
    const globs = entries.filter((entry) => isGlob(entry.pattern));
    if (globs.length === 0) {
      return { files: [...byUrl].map(([url, entry]) => ({ url, entry })), unexpanded: [] };
    }
    if (!source.expandGlob) {
      return { files: [...byUrl].map(([url, entry]) => ({ url, entry })), unexpanded: globs };
    }
    const urls = await source.expandGlob(
      ownerSource,
      entries.map((entry) => entry.pattern),
    );
    const expanded = new Set(urls);
    const unreached = [...byUrl].filter(([url, entry]) => !expanded.has(url) && !entry.pattern.startsWith("!"));
    return {
      files: [...urls.map((url) => ({ url, entry: byUrl.get(url) })), ...unreached.map(([url, entry]) => ({ url, entry }))],
      unexpanded: [],
    };
  }

  /** Find the owning telo.yaml for `fileUrl` (or use it directly if it's an
   *  owner) and return the `LoadedGraph` rooted at that owner. Returns
   *  `null` only when `fileUrl` is neither an owner nor reachable from one
   *  via parent-directory traversal. */
  async loadGraphForFile(
    fileUrl: string,
    options?: LoadOptions,
  ): Promise<{ graph: LoadedGraph; ownerUrl: string } | null> {
    try {
      const owner = await this.loadFile(fileUrl, options);
      const isOwner = owner.manifests.some((m) => m && isModuleKind(m.kind));
      if (isOwner) {
        const graph = await this.loadGraph(fileUrl, options);
        return { graph, ownerUrl: graph.rootSource };
      }
    } catch (err) {
      const normalized = fileUrl.replace(/\\/g, "/");
      if (
        normalized.endsWith(`/${DEFAULT_MANIFEST_FILENAME}`) ||
        normalized === DEFAULT_MANIFEST_FILENAME
      ) {
        throw err;
      }
    }

    const source = this.pick(fileUrl);
    if (!source.resolveOwnerOf) return null;
    const ownerUrl = await source.resolveOwnerOf(fileUrl);
    if (!ownerUrl) return null;
    const graph = await this.loadGraph(ownerUrl, options);
    return { graph, ownerUrl: graph.rootSource };
  }

}
