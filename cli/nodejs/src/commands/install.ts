import { Loader, flattenForAnalyzer, type PlatformTarget } from "@telorun/analyzer";
import {
  ControllerLoader,
  Kernel,
  LocalFileSource,
  LocalManifestCacheSource,
  defaultTransportRegistry,
  isRemoteEntry,
  resolveCacheRoot,
  resolveEntryDir,
  writeManifestCache,
} from "@telorun/kernel";
import type { ModuleArtifact, RuntimeDiagnostic, SiblingLibraryMap } from "@telorun/kernel";
import type { ResourceManifest } from "@telorun/sdk";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import type { Argv } from "yargs";
import {
  describeGaps,
  describePlatformTarget,
  parsePlatformTarget,
  warmModuleLayers,
} from "../bundle/warm-layers.js";
import { writeNestedOriginDigests } from "../bundle/nested-origin-digests.js";
import { stageLocalSources } from "../bundle/stage-local-sources.js";
import { countRootErrors, createLogger, formatDiagnostics, type Logger } from "../logger.js";
import { outEmit, outErrLine, outLine, output } from "../output.js";


/** What determines an axis an install left open. */
const INSTALL_REMEDY = "Name the target with --platform os/arch[/libc] and --abi.";

export interface ControllerJob {
  purls: string[];
  baseUri: string;
  /** Human-readable label derived from the first PURL, used for output. */
  label: string;
  /** Definitions that reference this controller set — for diagnostic output on failure. */
  definitions: Array<{ kind: string; name: string }>;
}

/**
 * Walks the manifest graph (following imports), collects every
 * Telo.Definition with a `controllers` array, and dedupes by the exact PURL
 * list so the ControllerLoader cache is hit only once per unique package.
 */
export function collectControllerJobs(manifests: ResourceManifest[]): ControllerJob[] {
  const byKey = new Map<string, ControllerJob>();

  for (const m of manifests) {
    if (m.kind !== "Telo.Definition") continue;
    const controllers = (m as any).controllers as string[] | undefined;
    if (!controllers?.length) continue;

    const baseUri = ((m.metadata as any)?.source as string | undefined) ?? "";
    // Cache key mirrors ControllerLoader's own cache key (first PURL), plus the
    // baseUri so two definitions with the same PURL but different local_path
    // resolution roots are treated as independent jobs.
    const key = `${controllers[0]}|${baseUri}`;
    const label = controllers[0];

    const existing = byKey.get(key);
    const ref = { kind: m.kind, name: m.metadata?.name ?? "(unnamed)" };
    if (existing) {
      existing.definitions.push(ref);
      continue;
    }
    byKey.set(key, { purls: controllers, baseUri, label, definitions: [ref] });
  }

  return Array.from(byKey.values());
}

/**
 * Bake the kernel's analysis caches into `<entryDir>/.telo/cache/manifests/` so a
 * prebuilt image boots without re-deriving them. `writeManifestCache` (above)
 * only warms the URL→content manifest cache and `.telo/cache/npm/`; the analysis
 * stamp (`.validated.json`) and the compiled `__validators/` schema cache are
 * produced exclusively by `kernel.load`. Without this pass the runtime
 * `kernel.load` — running on a read-only session rootfs — misses the stamp,
 * re-runs the full validation walk on every boot, and fails to persist either
 * cache (EROFS / ENOENT noise on stderr).
 *
 * Runs the same offline `kernel.load` the runtime uses (LocalFileSource +
 * LocalManifestCacheSource, same registry URL) in `analyzeOnly` mode, so the
 * stamp's content signature matches byte-for-byte at run time. A manifest that
 * fails here fails the install: the tree an install produces is what an image
 * boots from, and a warning in a build log is one nobody reads — the image
 * would ship and fail on its first start.
 */
async function warmAnalysisCache(
  entryPath: string,
  entryDir: string | null,
  displayPath: string,
  log: Logger,
  cacheRoot: string,
): Promise<boolean> {
  const manifestsDir = path.join(cacheRoot, "manifests");
  const kernel = new Kernel({
    sources: [new LocalFileSource(), new LocalManifestCacheSource(entryDir ?? "", manifestsDir)],
  });
  try {
    await kernel.load(entryPath, { analyzeOnly: true, cacheDir: cacheRoot });
  } catch (err) {
    const attached = (err as { diagnostics?: RuntimeDiagnostic[] })?.diagnostics;
    const diagnostics: RuntimeDiagnostic[] = attached?.length
      ? attached
      : [
          {
            message: err instanceof Error ? err.message : String(err),
            code: (err as { code?: string })?.code,
          },
        ];
    formatDiagnostics(diagnostics, log, displayPath, kernel.getLoadedGraph());
    const errorCount = countRootErrors(diagnostics);
    outErrLine(`\n${log.err.error(`${errorCount} error${errorCount !== 1 ? "s" : ""}`)}`);
    return false;
  }
  outLine(
    `  ${log.ok("✓")}  warmed analysis cache in ${log.dim(shown(manifestsDir))}`,
  );
  return true;
}

/** A directory as the operator reads it: relative when it is beneath the working directory. */
function shown(dir: string): string {
  const relative = path.relative(process.cwd(), dir);
  return relative.startsWith("..") || path.isAbsolute(relative) ? dir : relative;
}

/** What one `telo install` invocation shares across the entries it installs. */
interface InstallRun {
  readonly platform: PlatformTarget;
  /** Whether this install is for a platform the operator NAMED, which is what
   *  makes its tree something another machine will run from. */
  readonly deliverable: boolean;
  readonly log: Logger;
  /** The cache root of the entry the operator named: a child application runs
   *  in its parent's kernel, so what it needs is warmed there. */
  readonly cacheRoot?: string;
  /** Entries already installed or being installed, so a child reached twice, or
   *  one that runs its own parent, is warmed once. */
  readonly seen: Set<string>;
}

/** What `loader.loadGraph` names a child application as, turned back into what
 *  `installOne` takes: a path for a file, the reference for anything else. */
function installTarget(resolved: string): string {
  return resolved.startsWith("file://") ? fileURLToPath(resolved) : resolved;
}

/**
 * Install every application the entry's resources run — a kind declaring
 * `x-telo-application-source` — and those its imported libraries' resources run,
 * each into the cache the entry shares with them, transitively. A child that
 * cannot be loaded fails the install: it is part of what the entry boots.
 */
async function installChildren(
  loader: Loader,
  graph: Awaited<ReturnType<Loader["loadGraph"]>>,
  run: InstallRun,
  cacheRoot: string,
): Promise<boolean> {
  const { log } = run;
  let ok = true;
  for (const declared of [graph.applicationSources, graph.moduleApplicationSources]) {
    for (const [declaringFile, loads] of declared ?? []) {
      for (const [written, load] of loads) {
        if ("failure" in load) {
          outErrLine(
            `${log.err.error("error")}  the child application '${written}' named in ${declaringFile} ` +
              `could not be loaded: ${load.failure.error.message}`,
          );
          ok = false;
          continue;
        }
        const target = installTarget(await loader.resolveImportUrl(declaringFile, written));
        outLine(`Installing the child application ${log.dim(written)}`);
        const installed = await installOne(target, { ...run, cacheRoot: run.cacheRoot ?? cacheRoot });
        ok = installed && ok;
      }
    }
  }
  return ok;
}

async function installOne(inputPath: string, run: InstallRun): Promise<boolean> {
  const { platform, deliverable, log } = run;
  const remote = isRemoteEntry(inputPath);
  const entryPath = remote ? inputPath : path.resolve(process.cwd(), inputPath);
  const displayPath = remote ? entryPath : path.relative(process.cwd(), entryPath);
  const identity = remote ? entryPath.replace(/#.*$/, "") : entryPath;
  if (run.seen.has(identity)) return true;
  run.seen.add(identity);

  // The install pass deliberately does NOT register LocalManifestCacheSource:
  // its job is to converge `.telo/cache/manifests/` with whatever each origin
  // currently serves for the pinned versions. Reading from the cache here
  // would freeze stale bytes in place — re-running `telo install` could
  // never refresh a corrupted or outdated entry without manual deletion.
  const entryDir = resolveEntryDir(entryPath);
  // Resolve the `.telo` cache root once (honours TELO_CACHE_DIR so a prebuilt
  // image bakes deps at the relocated root; a remote entry's is the per-user
  // `<cache>/remote`) and thread it to the manifest cache, controller install
  // root, and analysis-warm pass.
  const cacheRoot = run.cacheRoot ?? resolveCacheRoot(entryPath);
  if (!cacheRoot) {
    outErrLine(
      `${displayPath}  ${log.err.error("error")}  there is no cache directory to install into: ` +
        (remote
          ? "this machine has no per-user cache (HOME, or LOCALAPPDATA on Windows, is unset). "
          : "") +
        "Set TELO_CACHE_DIR to a directory of your own.",
    );
    return false;
  }
  const loader = new Loader([new LocalFileSource(), ...defaultTransportRegistry().sources()]);
  let manifests: ResourceManifest[];
  let graph: Awaited<ReturnType<typeof loader.loadGraph>>;
  try {
    // `desugarImports` so inline `imports:` maps expand into synthetic
    // Telo.Import manifests and the graph walk follows them, so every
    // transitive import is discovered, cached, and analyzed.
    graph = await loader.loadGraph(entryPath, { desugarImports: true, migrate: true });
    if (graph.errors.length > 0) throw graph.errors[0].error;
    manifests = flattenForAnalyzer(graph);
  } catch (err) {
    outErrLine(
      `${displayPath}  ${log.err.error("error")}  ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return false;
  }

  // The artifact of each module that ships a payload, keyed by canonical source
  // — the key a definition's `metadata.source` carries. The controller
  // pre-install pass below needs it: a published module's bundled controller
  // lives in its artifact's layers, not beside its cached manifest, so a
  // `pkg:telo` candidate resolved without the artifact is env-missing and the
  // job fails on a module `telo run` loads fine.
  let moduleArtifacts: Map<string, ModuleArtifact> | undefined;

  // The sibling libraries each module's bundles import by bare specifier. A
  // bundle externalizes `@telorun/cache`, so installing its controller without
  // this map fails to import a module `telo run` loads fine.
  let moduleLibraries: Map<string, SiblingLibraryMap> | undefined;

  // Persist every imported manifest to `<entry-dir>/.telo/cache/manifests/` so the
  // boot path (`telo run`) can resolve every import from disk and skip
  // the network round-trip. The Dockerfile `COPY --from=build /srv /srv`
  // line then carries this whole tree into the production image.
  {
    const manifestsDir = path.join(cacheRoot, "manifests");
    try {
      const written = await writeManifestCache(graph, entryDir ?? "", manifestsDir);
      await writeNestedOriginDigests(graph, manifestsDir);
      if (written.length > 0) {
        outLine(
          `  ${log.ok("✓")}  cached ${written.length} manifest${written.length !== 1 ? "s" : ""} to ${log.dim(shown(manifestsDir))}`,
        );
      }
      // Warm every layer this target needs. `run` fetches lazily, so a hit here
      // is what makes a later run — or a baked image, or a packaged app —
      // need no network. A layer that did NOT land is a refusal rather than a
      // warning: the tree this produces is the only cache its consumer has, so
      // the gap would surface as a boot failure on another machine.
      const warmed = await warmModuleLayers(graph, entryDir ?? "", manifestsDir, platform, cacheRoot, defaultTransportRegistry());
      if (warmed.gaps.length > 0) {
        // **Fatal for a NAMED target, a warning for this machine.** An install
        // for a platform the operator named is a deliverable — a baked image, a
        // payload — whose tree is the only cache its consumer will ever have, so
        // a gap there is a boot failure elsewhere. An install for the host is an
        // optimization over a `telo run` that can still fetch what it needs, and
        // failing it would stop a developer's install over a layer the next run
        // would pull anyway.
        if (deliverable) {
          outErrLine(`${displayPath}  ${log.err.error("error")}  ${describeGaps(warmed.gaps, INSTALL_REMEDY)}`);
          return false;
        }
        outErrLine(`${displayPath}  ${log.err.warn("⚠")}  ${describeGaps(warmed.gaps, INSTALL_REMEDY)}`);
      }
      moduleArtifacts = warmed.artifacts;
      moduleLibraries = warmed.libraries;
      if (warmed.materialized > 0) {
        outLine(
          `  ${log.ok("✓")}  materialized ${warmed.materialized} module layer${warmed.materialized !== 1 ? "s" : ""} ` +
            `for ${log.dim(describePlatformTarget(platform))}`,
        );
      }
      // The files a local module's `sources:` block stages, which a run would
      // otherwise fetch on first use — and cannot, offline or on a read-only tree.
      const stagedSources = await stageLocalSources(graph);
      for (const unpinned of stagedSources.unpinned) {
        outErrLine(
          `${displayPath}  ${log.err.warn("⚠")}  ${unpinned} has no pin, so it cannot be staged; ` +
            `run \`telo release stage --pin\` to write one.`,
        );
      }
      if (stagedSources.failures.length > 0) {
        outErrLine(
          `${displayPath}  ${log.err.error("error")}  ${stagedSources.failures.join("\n  ")}`,
        );
        return false;
      }
      if (stagedSources.staged > 0) {
        outLine(
          `  ${log.ok("✓")}  staged ${stagedSources.staged} source file${stagedSources.staged !== 1 ? "s" : ""}`,
        );
      }
    } catch (err) {
      outErrLine(
        `${displayPath}  ${log.err.error("error")}  failed to write manifest cache: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return false;
    }
  }

  const jobs = collectControllerJobs(manifests);

  if (jobs.length === 0) {
    outLine(log.ok("✓") + `  ${displayPath}: no controllers to install`);
    return (
      (await warmAnalysisCache(entryPath, entryDir, displayPath, log, cacheRoot)) &&
      (await installChildren(loader, graph, run, cacheRoot))
    );
  }

  outLine(`Installing ${jobs.length} controller${jobs.length !== 1 ? "s" : ""} for ${log.dim(displayPath)}`);

  // The install BASE, exactly as `kernel.load(...)` threads it at run time; the
  // loader keys the root within it by where the realm package sits relative to
  // the tree, plus the HOST platform, so warming here fills the tree the later
  // run reads. The host is what decides that, never `--platform`: that flag
  // selects which module layers to warm and may name another architecture,
  // while an npm install materializes packages for the machine it runs on.
  // pathToFileURL handles non-ASCII bytes and Windows drive letters
  // correctly; bare `file://` concatenation breaks on either.
  const entryUrl = remote ? entryPath : pathToFileURL(entryPath).toString();
  const controllerLoader = new ControllerLoader({
    entryUrl,
    installRoot: path.join(cacheRoot, "npm"),
    // A published bundle is imported from a linked entry under the cache root,
    // which this warms for the run.
    cacheRoot,
  });
  const started = Date.now();
  // `job.baseUri` is the declaring module's canonical source — the exact key
  // `warmModuleLayers` filed its artifact under (and the kernel's
  // `getModuleArtifact` uses at run time).
  const results = await Promise.allSettled(
    jobs.map((job) =>
      controllerLoader.load(
        job.purls,
        job.baseUri,
        undefined,
        moduleArtifacts?.get(job.baseUri),
        moduleLibraries?.get(job.baseUri),
      ),
    ),
  );

  let failed = 0;
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const result = results[i];
    if (result.status === "fulfilled") {
      outLine(`  ${log.ok("✓")}  ${job.label}`);
    } else {
      failed++;
      const reason = result.reason;
      const msg = reason instanceof Error ? reason.message : String(reason);
      outErrLine(`  ${log.err.error("✗")}  ${job.label}`);
      outErrLine(`       ${log.err.dim(msg)}`);
      for (const ref of job.definitions) {
        outErrLine(`       ${log.err.dim(`referenced by ${ref.kind} ${ref.name}`)}`);
      }
    }
  }

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  if (failed === 0) {
    outLine(`\n${log.ok("✓")}  ${jobs.length} installed in ${elapsed}s`);
    return (
      (await warmAnalysisCache(entryPath, entryDir, displayPath, log, cacheRoot)) &&
      (await installChildren(loader, graph, run, cacheRoot))
    );
  }
  outLine(
    `\n${log.error(`${failed} failed`)}, ${jobs.length - failed} installed in ${elapsed}s`,
  );
  return false;
}

export async function install(argv: {
  paths: string[];
  platform?: string;
  abi?: string;
}): Promise<void> {
  const log = createLogger(false);

  // The platform whose layers get warmed. Explicit so a baked image can be built
  // from a machine of a different architecture; the host otherwise.
  let platform: PlatformTarget;
  try {
    platform = parsePlatformTarget(argv.platform, argv.abi);
  } catch (err) {
    outErrLine(log.err.error("error") + `  ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  let failed = false;
  const installed: string[] = [];
  const failures: string[] = [];
  const seen = new Set<string>();
  for (const p of argv.paths) {
    const ok = await installOne(p, { platform, deliverable: argv.platform !== undefined, log, seen });
    (ok ? installed : failures).push(p);
    if (!ok) failed = true;
  }

  outEmit({ ok: !failed, installed, failed: failures });

  // `process.exitCode`, not `process.exit()`: the structured payload was just
  // written, and on a pipe `write` is asynchronous while `exit` does not flush. A
  // large diagnostic set exceeds the 64 KB pipe buffer, and truncated JSON is a
  // parse failure for the one consumer this format exists for. Returning lets
  // the event loop drain.
  if (failed) process.exitCode = 1;
}

export function installCommand(yargs: Argv): Argv {
  return yargs.command(
    "install <paths..>",
    "Warm the cache of one or more Telo applications — controllers, imported modules and their layers, the files their sources: stage, the child applications they run — so they start with no network",
    (y) =>
      y
        .positional("paths", {
          describe:
            "Paths to YAML manifests, directories containing telo.yaml, HTTP(S) URLs, or a published " +
            "application, oci://<host>/<repository>@<version or digest>[#<pin>]; a remote one is " +
            "warmed into the per-user cache (<cache>/telo/remote) that `telo run` reads, unless TELO_CACHE_DIR names one",
          type: "string",
          array: true,
          demandOption: true,
        })
        .option("platform", {
          type: "string",
          describe:
            "Platform whose module layers to pre-fetch, as os/arch[/libc] " +
            "(e.g. linux/amd64, linux/arm64/musl). Defaults to the host — set it " +
            "when baking an image for a different architecture.",
        })
        .option("abi", {
          type: "string",
          describe:
            "Runtime ABI whose module layers to pre-fetch, as <family>-<version> " +
            "(e.g. node-137 for Node 24). Omitted, layers built for one ABI are " +
            "skipped and reported.",
        }),
    async (argv) => {
      await install(argv as any);
    },
  );
}
