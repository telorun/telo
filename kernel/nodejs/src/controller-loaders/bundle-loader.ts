import {
  describeSelector,
  normalizeNativePath,
  selectorFromQualifiers,
  selectorMatches,
  type ArtifactSelector,
  type ModuleSources,
  type PlatformTarget,
} from "@telorun/analyzer";
import {
  ArchiveContentError,
  ArchiveFetchError,
  describeStagingFailure,
  ensureStagedEntry,
  type ArchiveReader,
  type EnsuredEntryState,
} from "../bundle/source-staging.js";
import { ControllerInstance, RuntimeError, type Logger } from "@telorun/sdk";
import * as fs from "fs/promises";
import { createRequire } from "module";
import { PackageURL } from "packageurl-js";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import {
  hostPlatformTarget,
  NODE_HOSTED_FORMATS,
  type ModuleArtifact,
} from "../bundle/module-artifact.js";
import type { ControllerResolveSource, ControllerWorkReporter } from "../controller-loader.js";
import { BundlePreparations } from "./bundle-preparations.js";
import { ControllerEnvMissingError, projectNapiController } from "./napi-loader.js";
import { LINKED_DIRECTORY, librarySpecifierPackage, linkGraph, type LinkedBundle } from "./linked-entries.js";
import { ensureRealmShims, realmPackages } from "./realm.js";
import { isWritableShimSlot, writeIfChanged } from "./shim-package.js";

const requireFromHere = createRequire(import.meta.url);
import {
  buildControllerFromSource,
  canBuildFromSource,
  type SiblingLibrary,
} from "./source-bundle-builder.js";
import {
  NO_SIBLING_LIBRARIES,
  type ResolvedSiblingLibrary,
  type SiblingLibraryMap,
} from "./sibling-libraries.js";

/** A base URI whose files are already on disk: a `file://` URL or a bare
 *  absolute path. Everything else (`oci://`, `http(s)://`, `memory://`) names a
 *  module whose payload only exists inside an artifact. */
function isLocalBase(baseUri: string): boolean {
  return baseUri.startsWith("file://") || path.isAbsolute(baseUri);
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** A sibling library a working copy's bundle imports: its specifier, and the
 *  file it is imported from. */
interface LibraryShim {
  readonly specifier: string;
  readonly entryFile: string;
}

/** Where a bundle lies: in a published content entry rooted at `entryRoot`, or
 *  in a working copy. */
interface BundleLocation {
  readonly file: string;
  readonly entryRoot?: string;
}

/** The sibling libraries a bundle imports, as edges into the graph of every
 *  library bundle they reach. */
interface LibraryGraph {
  readonly edges: readonly { readonly specifier: string; readonly target: string }[];
  readonly graph: ReadonlyMap<string, LinkedBundle>;
}

/**
 * Write each sibling-library package into `node_modules/` beside a bundle in a
 * working copy, where the bundle directory is not the loader's: the
 * prebuilt-`path=` branch imports out of the module's own tree, where
 * `node_modules/@telorun/acme` may be a package manager's symlink INTO the
 * library's own source tree — writing through it would replace that package's
 * real `package.json`. So a slot is written only when it is absent or carries
 * the marker this loader stamps (`shim-package.ts`, shared with the realm). A
 * foreign package in the slot already resolves the specifier to real code; what
 * it costs is the single-scope property, so it is reported rather than passed
 * over in silence.
 *
 * The package re-exports the library's file by absolute URL, and every
 * consumer's package names the *same* file — Node keys its module registry by
 * resolved URL, so the library stays one module scope however many packages
 * point at it.
 */
async function ensureLibraryShims(
  bundleDir: string,
  entries: readonly LibraryShim[],
  cacheRoot: string | undefined,
  log?: Logger,
): Promise<void> {
  for (const shim of entries) {
    const dir = path.join(bundleDir, "node_modules", ...shim.specifier.split("/"));
    if (!(await isWritableShimSlot(dir, cacheRoot))) {
      log?.debug("left an existing package in a sibling-library slot", {
        "telo.library.specifier": shim.specifier,
        "telo.library.slot": dir,
        "telo.library.entry": shim.entryFile,
      });
      continue;
    }
    const pkg = librarySpecifierPackage(shim.specifier, pathToFileURL(shim.entryFile).href);
    for (const [name, content] of Object.entries(pkg.files)) {
      await writeIfChanged(path.join(dir, name), content);
    }
  }
}

/** Everything a working copy's bundle directory needs before the bundle is
 *  imported: the kernel-owned realm names, and one shim per sibling library. */
async function prepareBundleDir(
  bundleDir: string,
  shims: readonly LibraryShim[],
  cacheRoot: string | undefined,
  log?: Logger,
): Promise<void> {
  await ensureRealmShims(bundleDir, cacheRoot, log);
  await ensureLibraryShims(bundleDir, shims, cacheRoot, log);
}

/** The externals a build of `format` code takes from a sibling-library map: the
 *  specifier esbuild must not inline, and the source tree the post-build check
 *  proves was not reached by another route. A published sibling ships no sources,
 *  so it is externalized with no tree to check — there is nothing there to
 *  inline. */
function buildExternals(libraries: SiblingLibraryMap, format: string): SiblingLibrary[] {
  const out: SiblingLibrary[] = [];
  for (const library of libraries.values()) {
    if (library.selector.format !== format) continue;
    const sourceDir =
      library.moduleDir && library.localPath
        ? path.dirname(path.resolve(library.moduleDir, library.localPath))
        : undefined;
    out.push({ specifier: library.specifier, ...(sourceDir ? { sourceDir } : {}) });
  }
  return out;
}

/**
 * Loads a `pkg:telo` controller — a controller delivered inside the module's own
 * artifact, not fetched from an external package registry. Every PURL segment
 * carries meaning:
 *
 *   pkg:telo / local / <format> ? path=./nodejs/x.mjs # export
 *      type     ns       name          qualifier        subpath
 *
 *  - `type=telo` — Telo-delivered (not npm/cargo).
 *  - `namespace=local` — the delivery sub-mode: bundled in the module artifact.
 *    The namespace is what leaves room for a future sub-mode (a controller
 *    fetched as its own artifact). A non-`local` namespace → env-missing here
 *    (a different mode another branch/kernel would handle).
 *  - `name=<format>` — the artifact format the loader dispatches on (`js` /
 *    `napi` / `wasm`). Bundling is the one delivery not tied to an ecosystem's
 *    runtime (npm ⇒ JS, cargo ⇒ Rust; a bundle is just files), so the format is
 *    explicit. `js` is `import()`ed directly, a `napi` addon is `require`d; a
 *    format this kernel can't host → `ControllerEnvMissingError`, so
 *    `[pkg:telo/local/dylib …, pkg:telo/local/js …]` (or `[pkg:telo …, pkg:npm …]`)
 *    falls through to a candidate this — or another runtime's — kernel can load.
 *  - `path` — the file in the bundle; `#export` — the named export.
 *  - `local_path` — the TypeScript source `path=` was built from. Present only
 *    while the module is a working copy; a published artifact ships no `src/`.
 *    When the module arrives with **no artifact handle** and the source resolves
 *    on disk, the loader builds it (see `source-bundle-builder.ts`) rather than
 *    importing `path=`, so editing a controller and re-running picks the edit up
 *    with no build step. The guard is the absence of an artifact, not the shape
 *    of the base URI: a published module served from the on-disk manifest cache
 *    has a local base too, and its payload is the layer regardless.
 *

 * Two separate concerns for `js` bundles importing `@telorun/sdk`:
 *  - *Resolution* — the bare specifier must point at a real file. The bundle has
 *    no node_modules, so a generated package for each realm name is placed in a
 *    `node_modules/` beside it — in the linked entry it is imported from
 *    (`linked-entries.ts`) for a bundle the cache holds, in place for a working
 *    copy — and standard resolution then finds it on every runtime.
 *    Authors write a normal `import { Stream } from "@telorun/sdk"`; nothing
 *    special.
 *  - *Identity* — the generated package re-exports the instance the running
 *    kernel published into the process, so `Stream`/`InvokeError` are the
 *    kernel's own however the kernel itself was delivered — including from
 *    inside a single-file executable, where there is no SDK on disk to point at.
 *    (The SDK's globalThis/Symbol singletons also keep identity correct even when
 *    a publish step inlines the SDK into the bundle instead of leaving it
 *    external.)
 *
 * A missing/remote/unparseable bundle is `ControllerEnvMissingError` (fall
 * through); a bundle that loads but is malformed is a hard `ERR_CONTROLLER_INVALID`.
 */
export class BundleControllerLoader {
  /** The pin check of each staged addon, by absolute path: every kind a module
   *  selects out of one addon resolves it, and the file is hashed once. A check
   *  that failed or could not fetch is dropped, so the next resolution tries again. */
  private readonly stagedAddons = new Map<string, Promise<string | undefined>>();

  /** Where a dev build from `local_path` is cached (`<cache-root>/controller-src`).
   *  Absent for callers that resolved no cache root, which simply disables the
   *  source path — a prebuilt `path=` still loads. */
  constructor(
    private readonly cacheRoot?: string,
    /** Reports what resolution had to leave alone — a sibling-library slot an
     *  installer already owns, which resolves but not to this module's own copy. */
    private readonly log?: Logger,
    /** The load's preparations, shared by every kind's loader; this loader's own
     *  when none is given. */
    private readonly preparations: BundlePreparations = new BundlePreparations(),
    /** The kernel's archive reader for staging an addon; none means one per staging. */
    private readonly archives?: ArchiveReader,
    /** The platform candidates are resolved for: the one this process runs on, except for a
     *  tree prepared for another. */
    private readonly platform: () => PlatformTarget = hostPlatformTarget,
  ) {}

  /** A current build of `source`, once per load for each externals set. */
  private buildOnce(
    source: string,
    externals: SiblingLibrary[],
    report?: ControllerWorkReporter,
  ): Promise<string> {
    return this.preparations.once(`build\0${source}\0${JSON.stringify(externals)}`, () =>
      buildControllerFromSource(source, this.cacheRoot!, externals, report, this.log),
    );
  }

  /** Whether a file every kind of a module asks about is on disk, once per load. */
  private existsOnce(file: string): Promise<boolean> {
    return this.preparations.once(`exists\0${file}`, () => pathExists(file));
  }

  /**
   * The file to import for a bundle at `location`, every bundle it reaches made
   * importable: a bundle in a published entry is imported from its linked entry
   * (`linked-entries.ts`), a working copy's from where it lies, with its packages
   * written beside it. Once per load for each bundle and library set.
   */
  private preparedFile(location: BundleLocation, libraries: LibraryGraph, purl: string): Promise<string> {
    const { file, entryRoot } = location;
    const key = `link\0${file}\0${entryRoot ?? ""}\0${JSON.stringify(libraries.edges)}`;
    return this.preparations.once(key, async () => {
      const graph = new Map(libraries.graph);
      graph.set(file, { file, ...(entryRoot !== undefined ? { entryRoot } : {}), libraries: libraries.edges });
      let imported: Map<string, string>;
      try {
        imported = await linkGraph(graph, file, {
          linkedRoot: this.cacheRoot === undefined ? undefined : path.join(this.cacheRoot, LINKED_DIRECTORY),
          realm: realmPackages(this.log),
          once: (name, work) => this.preparations.once(name, work),
          ...(this.log ? { log: this.log } : {}),
        });
      } catch (err) {
        throw new ControllerEnvMissingError(
          `pkg:telo controller "${purl}": the bundle at "${file}" cannot be linked with the packages ` +
            `it imports: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      for (const [id, importedFile] of imported) {
        const bundle = graph.get(id)!;
        if (bundle.entryRoot !== undefined) continue;
        const dir = path.dirname(importedFile);
        const shims = bundle.libraries.map(({ specifier, target }) => ({ specifier, entryFile: imported.get(target)! }));
        await this.preparations.once(`dir\0${dir}\0${JSON.stringify(shims)}`, () =>
          prepareBundleDir(dir, shims, this.cacheRoot, this.log),
        );
      }
      return imported.get(file)!;
    });
  }

  async load(
    purl: string,
    baseUri: string,
    artifact?: ModuleArtifact,
    libraries: SiblingLibraryMap = NO_SIBLING_LIBRARIES,
  ): Promise<{ instance: ControllerInstance; source: ControllerResolveSource }> {
    const { source, importInstance } = await this.resolve(purl, baseUri, artifact, libraries);
    return { instance: await importInstance(), source };
  }

  /**
   * Every sibling library this bundle imports, located on disk, with every
   * library those import in turn: the edges out of the bundle, and the graph of
   * library bundles they reach.
   *
   * Filtered to the candidate's own format: a `js` bundle imports the `js` entry
   * point, and a Rust crate of the same module — a different specifier entirely —
   * is not its business. The host platform gate is the same one the candidate
   * itself passed, since a library layer is selected exactly as a controller
   * layer is. A library is one bundle however many importers reach it, so a cycle
   * of libraries importing each other is one set of the graph.
   */
  private async libraryGraph(libraries: SiblingLibraryMap, format: string, purl: string): Promise<LibraryGraph> {
    const host = this.platform();
    const graph = new Map<string, LinkedBundle>();
    const edgesOf = async (from: SiblingLibraryMap): Promise<{ specifier: string; target: string }[]> => {
      const edges: { specifier: string; target: string }[] = [];
      for (const library of from.values()) {
        if (library.selector.format !== format) continue;
        if (!selectorMatches(library.selector, host)) continue;
        const location = await this.preparations.once(
          `library\0${library.moduleSource}\0${library.specifier}\0${format}`,
          () => this.libraryLocation(library, format, purl),
        );
        edges.push({ specifier: library.specifier, target: location.file });
        if (graph.has(location.file)) continue;
        const own: { specifier: string; target: string }[] = [];
        graph.set(location.file, {
          file: location.file,
          ...(location.entryRoot !== undefined ? { entryRoot: location.entryRoot } : {}),
          libraries: own,
        });
        own.push(...(await edgesOf(library.libraries)));
      }
      return edges;
    };
    return { edges: await edgesOf(libraries), graph };
  }

  /**
   * Where a library's specifier resolves to.
   *
   * Every failure here is `ControllerEnvMissingError`, and that is a choice worth
   * defending: it is not "this host lacks an environment" in the ordinary sense.
   * But a library is resolved **per format**, so a failure is scoped to ONE
   * candidate — the `js` library being absent says nothing about whether a
   * `napi` candidate of the same kind can run, and the candidate list is exactly
   * the mechanism for trying it. Failing hard would abort a list a sibling
   * candidate could still satisfy. It also matches how the controller path
   * already treats the same shapes: a missing bundle file and a selector the
   * artifact ships no layer for are both env-missing there. What must never be
   * masked this way is a *build* failure or a malformed bundle, and neither is
   * reachable from here — those keep their hard codes. Each message names the
   * sibling module and the action, and the aggregated
   * `ERR_CONTROLLER_NOT_FOUND` carries every one of them.
   */
  private async libraryLocation(
    library: ResolvedSiblingLibrary,
    format: string,
    purl: string,
  ): Promise<BundleLocation> {
    if (library.artifact) {
      const resolved = await library.artifact.materializeLibrary(library.selector);
      if (!resolved) {
        throw new ControllerEnvMissingError(
          `pkg:telo controller "${purl}" imports "${library.specifier}", but module ` +
            `${library.moduleSource} ships no ${format} library layer for it ` +
            `(has: ${library.artifact.describeLayers()}). Republish that module.`,
        );
      }
      return { file: path.resolve(resolved.layer.dir, library.path), entryRoot: resolved.layer.dir };
    }

    if (!library.moduleDir) {
      throw new ControllerEnvMissingError(
        `pkg:telo controller "${purl}" imports "${library.specifier}", but module ` +
          `${library.moduleSource} has no local directory to resolve its library entry point in.`,
      );
    }

    // Working copy: the source is authoritative, exactly as it is for a
    // controller — a stale checked-in bundle would otherwise shadow the edit.
    const source = library.localPath
      ? path.resolve(library.moduleDir, library.localPath)
      : undefined;
    if (
      source !== undefined &&
      this.cacheRoot !== undefined &&
      (await this.existsOnce(source)) &&
      (await canBuildFromSource())
    ) {
      const built = await this.buildOnce(source, buildExternals(library.libraries, format));
      return { file: built, entryRoot: path.dirname(built) };
    }

    const prebuilt = path.resolve(library.moduleDir, library.path);
    if (await pathExists(prebuilt)) return { file: prebuilt };
    throw new ControllerEnvMissingError(
      `pkg:telo controller "${purl}" imports "${library.specifier}", whose entry point is not at ` +
        `"${prebuilt}"${source ? ` and whose source "${source}" cannot be built here` : ""}.`,
    );
  }

  /**
   * Resolve without importing: parse + validate the PURL, reject a candidate this
   * host cannot run, materialize the layer that carries it, confirm the file
   * exists, and ensure the realm symlinks — all fail-fast checks — but defer the
   * bundle `import()` (the eval cost) into the returned `importInstance` thunk.
   * Used by lazy controller loading.
   */
  async resolve(
    purl: string,
    baseUri: string,
    artifact?: ModuleArtifact,
    libraries: SiblingLibraryMap = NO_SIBLING_LIBRARIES,
    report?: ControllerWorkReporter,
    sources?: ModuleSources,
  ): Promise<{ source: ControllerResolveSource; importInstance: () => Promise<ControllerInstance> }> {
    let parsed: PackageURL;
    try {
      parsed = PackageURL.fromString(purl);
    } catch (err) {
      throw new ControllerEnvMissingError(
        `Unparseable pkg:telo PURL "${purl}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // Delivery sub-mode lives in the namespace; this loader handles bundled
    // (`local`) controllers. Anything else (a future sub-mode) is env-missing
    // so the candidate list falls through.
    if (parsed.namespace !== "local") {
      throw new ControllerEnvMissingError(
        `pkg:telo controller "${purl}" must use the "local" namespace (pkg:telo/local/<format>); got "${parsed.namespace ?? "(none)"}"`,
      );
    }

    // Format is the PURL name. The Node kernel hosts `js` bundles and `napi`
    // addons; any other format (`dylib`, which only the Rust kernel opens, `wasm`,
    // a future one) is env-missing so the list falls through to a sibling this —
    // or another runtime's — kernel can load.
    const format = parsed.name;
    if (!NODE_HOSTED_FORMATS.has(format)) {
      throw new ControllerEnvMissingError(
        `pkg:telo controller "${purl}": format "${format}" is not hostable by the Node bundle loader ` +
          `(supports ${[...NODE_HOSTED_FORMATS].map((f) => `"${f}"`).join(", ")})`,
      );
    }

    const relPath = parsed.qualifiers?.path;
    if (!relPath) {
      throw new ControllerEnvMissingError(
        `pkg:telo controller "${purl}" is missing a "path" qualifier`,
      );
    }

    // Platform gate, BEFORE any materialization. A candidate list names one
    // binary per platform, so checking the host first is what keeps a fallthrough
    // from downloading every platform's layer on the way to the right one.
    const selector = selectorFromQualifiers(format, parsed.qualifiers, `controller "${purl}"`);
    const host = this.platform();
    if (!selectorMatches(selector, host)) {
      throw new ControllerEnvMissingError(
        `pkg:telo controller "${purl}" targets ${describeSelector(selector)}, which does not ` +
          `match this host (${host.os ?? "unknown os"}/${host.arch ?? "unknown arch"}` +
          `${host.libc ? `/${host.libc}` : ""}${host.abi ? `, abi ${host.abi}` : ""})`,
      );
    }

    const fragment = parsed.subpath;

    // A prebuilt addon: nothing to build, no bundle directory to prepare — an
    // N-API module imports nothing by bare specifier.
    if (format === "napi") {
      return this.resolveNapi(purl, relPath, selector, fragment, baseUri, artifact, report, sources);
    }

    // Dev path: a module that is a working copy — no artifact behind it — with a
    // `local_path` source on disk is built from that source, because the source
    // is what is authoritative there. An artifact means the payload IS the layer,
    // so this never fires for a published module, including one served from the
    // on-disk manifest cache (whose base is local but whose payload is a layer).
    //
    // esbuild is probed HERE rather than inside the build. It is an optional
    // dependency so that an install skipping optionals still runs published
    // artifacts — and a working copy that has run its build script has the same
    // prebuilt file on disk. Deciding it lazily would turn "no bundler" into a
    // hard failure standing next to a perfectly good bundle, and the candidate
    // list could not rescue it: the fallback belongs to this same PURL, not to a
    // sibling candidate.
    const cacheRoot = this.cacheRoot;
    const sourceFile = artifact ? undefined : this.localSourceFile(parsed, baseUri);
    const buildFromSource =
      sourceFile !== undefined &&
      cacheRoot !== undefined &&
      (await this.existsOnce(sourceFile)) &&
      (await canBuildFromSource());
    // Every sibling library this bundle imports, resolved before the bundle is:
    // its `import { KeyedClaim } from "@telorun/acme"` has to have a file
    // behind it, and which file that is depends on the import graph rather than
    // on anything inside the bundle. Done at resolve time with the other
    // fail-fast checks, so an unresolvable library reports itself as a candidate
    // this host cannot run rather than as an opaque module-not-found at import.
    const linked = await this.libraryGraph(libraries, format, purl);

    if (buildFromSource) {
      // The same file the prebuilt branch would import, kept as the fallback for
      // an environment that stops being able to build between resolve and first
      // instantiation.
      const prebuilt = path.resolve(this.moduleDir(baseUri), relPath);
      return {
        source: "local",
        // Deferred like every other branch: the build is paid only when the
        // kind's controller loads, so a manifest pays only for the kinds it uses.
        // A build FAILURE is user code and propagates unchanged; only a missing
        // *environment* falls back, and only to a file that is actually there.
        importInstance: async () => {
          let built: string;
          try {
            // A dev build is a compile the caller waits on, and it is paid here
            // rather than at resolve — which is why the work signal is not tied
            // to the resolve phase. The reporter goes INTO the builder rather
            // than wrapping the call: only the builder knows whether its
            // content-addressed cache answered, and reporting a cache hit would
            // put a line on screen for work nobody waited for.
            built = await this.buildOnce(sourceFile!, buildExternals(libraries, format), report);
          } catch (err) {
            if (!(err instanceof ControllerEnvMissingError)) throw err;
            if (!(await pathExists(prebuilt))) throw err;
            return importControllerModule(await this.preparedFile({ file: prebuilt }, linked, purl), purl, fragment);
          }
          const file = await this.preparedFile({ file: built, entryRoot: path.dirname(built) }, linked, purl);
          return importControllerModule(file, purl, fragment);
        },
      };
    }

    // A published module's payload lives in its artifact, so materialize the one
    // layer carrying this candidate and resolve `path=` inside it. Nothing is
    // fetched here: the artifact handle owns the pinned ref and the verified
    // layer index, so an `oci://` module ref never reaches this loader as a path.
    let bundleDir: string;
    let entryRoot: string | undefined;
    // What this resolve actually cost. A module already on disk is `local`; an
    // artifact layer found extracted is `cache`; only a layer this call pulled
    // down reports `bundle`, the branch that made the user wait.
    let source: ControllerResolveSource = "local";
    if (artifact) {
      // By its own selector, not by re-matching the host: this candidate IS one
      // selector, and it is exactly the key of the layer that carries it.
      const resolved = await artifact.materializeController(selector, report);
      if (!resolved) {
        throw new ControllerEnvMissingError(
          `pkg:telo controller "${purl}": the module artifact ships no layer for ` +
            `${describeSelector(selector)} (has: ${artifact.describeLayers()})`,
        );
      }
      bundleDir = resolved.layer.dir;
      entryRoot = resolved.layer.dir;
      source = resolved.transferred ? "bundle" : "cache";
    } else {
      // No artifact: a module already on disk (local development, or a manifest
      // served from the on-disk cache). Its files sit next to the manifest.
      if (!isLocalBase(baseUri)) {
        throw new ControllerEnvMissingError(
          `pkg:telo controller "${purl}" cannot be located: the declaring module resolved from ` +
            `"${baseUri}", which is neither a local path nor an artifact with a layer index. ` +
            `A bundled controller ships in its module's artifact — republish the module, or ` +
            `import it from a local path during development.`,
        );
      }
      bundleDir = path.dirname(baseUri.startsWith("file://") ? fileURLToPath(baseUri) : baseUri);
    }

    const absFile = path.resolve(bundleDir, relPath);
    if (!(await this.existsOnce(absFile))) {
      throw new ControllerEnvMissingError(
        `pkg:telo controller bundle not found at "${absFile}" (from "${purl}")`,
      );
    }

    // Make bare `@telorun/sdk` (etc.) and every sibling library resolve before
    // importing the bundle, so authors write normal imports.
    const file = await this.preparedFile({ file: absFile, ...(entryRoot ? { entryRoot } : {}) }, linked, purl);

    return {
      source,
      importInstance: () => importControllerModule(file, purl, fragment),
    };
  }

  /**
   * Resolve a `napi` candidate: the addon at `path=`, out of the controller layer
   * carrying its selector for a published module, beside the manifest for a
   * source checkout. A missing file is env-missing like a missing bundle. The
   * addon has no ESM shape, so it is opened through `createRequire` and the
   * fragment names a property of its exports object.
   *
   * In a source checkout an addon a `sources:` entry stages is staged when missing
   * or stale and checked against its pin first — the rule `ctx.resolveNativeFile`
   * applies. An archive that could not be fetched is env-missing, like any addon
   * not on disk, so the next candidate (a source build) still gets its turn; bytes
   * that do not match the pin are a hard `ERR_STAGED_FILE_INVALID`.
   */
  private async resolveNapi(
    purl: string,
    relPath: string,
    selector: ArtifactSelector,
    fragment: string | undefined,
    baseUri: string,
    artifact: ModuleArtifact | undefined,
    report: ControllerWorkReporter | undefined,
    sources: ModuleSources | undefined,
  ): Promise<{ source: ControllerResolveSource; importInstance: () => Promise<ControllerInstance> }> {
    let dir: string;
    let source: ControllerResolveSource = "local";
    if (artifact) {
      const resolved = await artifact.materializeController(selector, report);
      if (!resolved) {
        throw new ControllerEnvMissingError(
          `pkg:telo controller "${purl}": the module artifact ships no layer for ` +
            `${describeSelector(selector)} (has: ${artifact.describeLayers()})`,
        );
      }
      dir = resolved.layer.dir;
      source = resolved.transferred ? "bundle" : "cache";
    } else if (isLocalBase(baseUri)) {
      dir = this.moduleDir(baseUri);
      const key = path.resolve(dir, relPath);
      let check = this.stagedAddons.get(key);
      if (!check) {
        check = assertStagedAddon(purl, dir, relPath, sources, this.log, this.archives);
        this.stagedAddons.set(key, check);
        check.then(
          (reason) => reason !== undefined && this.stagedAddons.delete(key),
          () => this.stagedAddons.delete(key),
        );
      }
      const unstaged = await check;
      // A stale addon may still be on disk, and it is never the one loaded.
      if (unstaged !== undefined) {
        throw new ControllerEnvMissingError(
          `pkg:telo controller "${purl}": the addon '${relPath}' is not available — ${unstaged}`,
        );
      }
    } else {
      throw new ControllerEnvMissingError(
        `pkg:telo controller "${purl}" cannot be located: the declaring module resolved from ` +
          `"${baseUri}", which is neither a local path nor an artifact with a layer index.`,
      );
    }
    const absFile = path.resolve(dir, relPath);
    if (!(await pathExists(absFile))) {
      throw new ControllerEnvMissingError(`pkg:telo controller addon not found at "${absFile}" (from "${purl}")`);
    }
    return {
      source,
      importInstance: async () => {
        let exports: unknown;
        try {
          exports = requireFromHere(absFile);
        } catch (err) {
          throw new RuntimeError(
            "ERR_CONTROLLER_INVALID",
            `pkg:telo controller "${purl}": failed to load the addon at "${absFile}": ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return projectNapiController(exports, fragment, absFile, `pkg:telo controller "${purl}"`);
      },
    };
  }

  /** The `local_path` source this candidate names, resolved against the declaring
   *  module's directory — or `undefined` when the candidate declares none, or the
   *  module is not on disk to resolve it against. */
  private localSourceFile(parsed: PackageURL, baseUri: string): string | undefined {
    const localPath = parsed.qualifiers?.local_path;
    if (!localPath || !isLocalBase(baseUri)) return undefined;
    return path.resolve(this.moduleDir(baseUri), localPath);
  }

  /** Directory of the declaring module's manifest. Only meaningful for a local
   *  base; callers gate on {@link isLocalBase} first. */
  private moduleDir(baseUri: string): string {
    return path.dirname(baseUri.startsWith("file://") ? fileURLToPath(baseUri) : baseUri);
  }
}

/**
 * Stage an addon a `sources:` entry stages, and refuse one that is unpinned or
 * does not match its pin, or whose staging cannot be known because the block does
 * not read. Resolves to why the addon could not be fetched — left to the
 * missing-file fallthrough — or `undefined` when it is on disk and verified. Any
 * other staging failure (a lock, a write) is `ERR_STAGING_FAILED`.
 */
async function assertStagedAddon(
  purl: string,
  moduleDir: string,
  relPath: string,
  sources: ModuleSources | undefined,
  log: Logger | undefined,
  archives: ArchiveReader | undefined,
): Promise<string | undefined> {
  const verdict = normalizeNativePath(relPath.trim());
  if (!("path" in verdict) || !sources) return undefined;
  for (const source of sources.sources) {
    const entry = source.entries.find((candidate) => candidate.path === verdict.path);
    if (!entry) continue;
    const by = `pkg:telo controller "${purl}": the addon '${verdict.path}' is staged by source '${source.name}'`;
    let state: EnsuredEntryState;
    try {
      state = await ensureStagedEntry(moduleDir, source, entry, { archives, log });
    } catch (err) {
      if (err instanceof ArchiveFetchError) return `it is staged by source '${source.name}': ${err.message}`;
      throw new RuntimeError(
        err instanceof ArchiveContentError ? "ERR_STAGED_FILE_INVALID" : "ERR_STAGING_FAILED",
        `${by}, ${describeStagingFailure(err)}`,
      );
    }
    if (state.state === "match") return undefined;
    throw new RuntimeError(
      "ERR_STAGED_FILE_INVALID",
      `${by}, which carries no pin to verify it against — run \`telo release stage --pin\`.`,
    );
  }
  // No readable source stages it; one that could not be read might, so the addon
  // is not loaded unverified — the rule `ctx.resolveNativeFile` applies.
  if (sources.problems.length > 0) {
    throw new RuntimeError(
      "ERR_STAGED_FILE_INVALID",
      `pkg:telo controller "${purl}": the module's sources: block cannot be read, so whether ` +
        `the addon '${verdict.path}' is staged — and what it must hash to — is unknown:\n` +
        sources.problems.map((problem) => `  ${problem.message}`).join("\n") +
        `\nRun \`telo check\` on the module.`,
    );
  }
  return undefined;
}

/** Import a built bundle and project out the controller the fragment names. A
 *  broken bundle (syntax error, failed import) is a real user-code failure and
 *  propagates; it is never masked as env-missing. */
async function importControllerModule(
  absFile: string,
  purl: string,
  fragment: string | undefined,
): Promise<ControllerInstance> {
  const mod = (await import(pathToFileURL(absFile).href)) as Record<string, ControllerInstance>;
  // Distinguish "no such export" from "export isn't a controller" so the error
  // points at the actual problem (mirrors the napi loader's project()).
  if (fragment && !(fragment in mod)) {
    throw new RuntimeError(
      "ERR_CONTROLLER_INVALID",
      `Bundled controller "${purl}": module "${absFile}" has no export named "${fragment}"`,
    );
  }
  const instance = fragment ? mod[fragment] : (mod as unknown as ControllerInstance);
  if (!instance || (!instance.create && !instance.register)) {
    throw new RuntimeError(
      "ERR_CONTROLLER_INVALID",
      `Bundled controller "${purl}" exports neither create() nor register()` +
        (fragment ? ` at fragment "#${fragment}"` : ""),
    );
  }
  return instance;
}
