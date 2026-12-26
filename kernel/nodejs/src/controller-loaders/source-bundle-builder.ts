import { DEFAULT_MANIFEST_FILENAME, type LibraryCandidate } from "@telorun/analyzer";
import { RuntimeError, type Logger } from "@telorun/sdk";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
// Type-only, so this builder stays free of a runtime edge to the dispatcher.
import type { ControllerWorkReporter } from "../controller-loader.js";

import { publishCacheDirectory } from "../cache-entries.js";
import { readOwnerManifest } from "../bundle/module-manifest.js";
import { ControllerEnvMissingError } from "./napi-loader.js";
import { REALM_COLLAPSE_NAMES } from "./realm.js";
import { loadEsbuild } from "./esbuild-runtime.js";
import { contributingInputs } from "./bundle-attribution.js";
import { BUNDLE_NOTICES_SUFFIX, joinNotices, noticesBeside } from "./bundle-notices.js";
import { PORTABLE_BUNDLE_OPTIONS, portableBundleText } from "./portable-bundle-text.js";
import { packageSupplyPlugin, RESOLUTION_PROBE, type PackageSupply } from "./package-supply.js";
import { holdBuild, replaceBuildIndex } from "./superseded-builds.js";

/**
 * Build a **local** module's bundled controller from its TypeScript source, so a
 * fresh clone runs `telo run ./manifest.yaml` with no build step.
 *
 * This is the dev half of `pkg:telo/local/js?path=…&local_path=…`: `path=` names
 * the prebuilt `.mjs` that ships in a published artifact, `local_path=` names the
 * source it was built from. When the declaring module is on disk with no artifact
 * behind it, the source is what is authoritative — a stale checked-in bundle
 * would otherwise shadow the edit the author just made.
 *
 * Same shape the kernel already runs twice: `NapiControllerLoader` builds a crate
 * from `local_path`, and `bundle-builder.ts` runs esbuild at load time over an npm
 * controller's dependency tree.
 *
 * ## How the cache is keyed
 *
 * A bundle's inputs are a graph — the module's own `src/**`, the shared TS
 * libraries it inlines, its dependency tree — so a staleness check anchored on
 * the entry point is wrong for the most common edit there is: a sibling file, or
 * a shared library one directory over. A build is therefore current while a
 * signature over **every input esbuild reported** is the one it was made under.
 *
 * That signature is each input's path, size and mtime, because the set spans a
 * whole dependency tree and a few thousand `stat`s cost less than the build they
 * avoid, while hashing every byte would cost more. A checkout that restores
 * byte-identical files therefore builds again, and two different contents with
 * the same size, written inside the same millisecond, collide — vanishingly
 * unlikely for hand edits, and bounded by the fact that this path only ever runs
 * against a working copy: a published artifact never takes it at all.
 *
 * What was built is named by its **content**: a build whose bytes are the ones a
 * kernel already runs is the same directory, imported as the same module, which
 * is how a reload tells a source that was merely saved from one that changed.
 *
 * Naming the output path (rather than overwriting one file) also makes
 * concurrency benign. The test suite spawns one kernel *process* per manifest, so
 * the contention is between processes, where an in-process single-flight gate
 * sees nothing. Two processes that race build identical bytes for identical keys,
 * and each publishes a directory of its own by an atomic rename — so a reader
 * sees a whole bundle or no bundle, never a torn one.
 *
 * A build an index no longer names is reclaimed by the family rule
 * (`superseded-builds.ts`), so a long-lived checkout does not accumulate one
 * bundle per save while a kernel still running from one keeps it.
 */

/** Cache layout under the kernel's cache root: the built bundles, plus one index
 *  entry per entry point recording the inputs its last build read. */
const CACHE_DIR = "controller-src";

/**
 * A module-owned library this bundle must **not** inline: the bare specifier its
 * sources import it by, and the tree that specifier's code lives in.
 *
 * Both halves are load-bearing. The specifier is what esbuild externalizes; the
 * tree is what the post-build check tests the metafile against, because an import
 * written some other way — a relative path into a sibling's sources, a subpath, a
 * transitive dependency that reaches the same file — would sail past an externals
 * list and silently restore the duplicated module scope this whole mechanism
 * exists to remove.
 *
 * The tree is the directory of the library's **entry source**, not the module's
 * own directory. A module directory holds its tests, and a test fixture module
 * nested inside one is a different module whose bundle is its own; taking the
 * whole directory would report every such fixture as an inlined sibling. What can
 * actually be inlined is what the entry point reaches, which is what it sits in.
 */
export interface SiblingLibrary {
  readonly specifier: string;
  /** Absolute directory of the library's entry source. Absent for a published
   *  sibling, which ships no sources for a consumer's build to reach. */
  readonly sourceDir?: string;
}

/**
 * The esbuild options a controller bundle is built with. They must match the
 * flags each module's `build` script passes, because a bundle a contributor runs
 * has to be the bundle that ships.
 *
 * The realm names stay external because the bundle loader resolves them to the
 * kernel's own loaded instance at load time (`realm.ts`). Inlining them would duplicate the runtime and
 * break the constructor identity `Stream` / `InvokeError` depend on. A sibling
 * module's declared specifier is external for the same reason one step out: the
 * loader resolves it to that module's own library layer, so every consumer —
 * and the owning module's own controllers — share one module scope.
 *
 * The banner defines `require` in module scope so esbuild's `__require` shim —
 * emitted for `require(...)` calls inside a bundled CJS dependency — falls
 * through to the real require instead of throwing "Dynamic require of X is not
 * supported", which it would in a `.mjs` where `require` is otherwise undefined.
 */
const CONTROLLER_BUNDLE_OPTIONS = {
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  // Inline a workspace TS library from its SOURCE, not from its `dist/`.
  //
  // Two reasons, and the first is load-bearing: `dist/` is a build output, so
  // resolving through it would make building a controller depend on having built
  // every library it inlines — which is exactly the build step this path exists
  // to remove, and it fails on a fresh clone with "Could not resolve". The second
  // is that the shipping build passes the same condition, so both inline the same
  // bytes; resolving to `dist` in one and `src` in the other would mean two
  // transpilers producing the bundle a contributor runs versus the one that ships.
  //
  // `source` is the conventional name for this and every inlined package declares
  // it ahead of `import`. A package that does not simply resolves as before.
  conditions: ["source"],
  banner: {
    js:
      'import { createRequire as __teloCreateRequire } from "node:module";' +
      "const require = __teloCreateRequire(import.meta.url);",
  },
  external: [...REALM_COLLAPSE_NAMES],
} as const;

/**
 * Fingerprint of the options above **and this module's externals**, folded into
 * every cache key.
 *
 * The output is a function of the inputs *and* how they were built, so a change
 * to the option set has to invalidate the cache the same way an edited source
 * does — otherwise a kernel upgrade that changes the banner or the externals
 * keeps serving bundles built the old way, which is the exact silent-stale-copy
 * failure the content-addressing exists to prevent. The externals now vary per
 * module, and they decide whether a library is inlined or resolved at load, so
 * they belong in the key for exactly the same reason the banner does.
 */
/** A digest of the plugins' own source. They are closures over nothing but
 *  their arguments, so their text IS the rule; a change to either changes every
 *  cache key that was built under the old one. */
function pluginRuleDigest(): string {
  return createHash("sha256")
    .update(String(nativeExternals))
    .update("\n")
    .update(String(rejectSubpathImports))
    .digest("hex")
    .slice(0, 12);
}

/** Moves when what a build directory holds changes: from 2 it holds the bundle
 *  alone, the packages it imports living in a linked entry the loader publishes. */
const BUILD_LAYOUT = 2;

/** Moves when what a portable build writes changes, leaving the builds a run loads
 *  current: from 2 it holds no comment, is ASCII, and has its notices beside it. */
const PORTABLE_LAYOUT = 2;

/** What a portable build adds to the options above. The notices of what it inlines go to
 *  a file of their own, which esbuild only does for an output it can name. */
const PORTABLE_CONTROLLER_OPTIONS = {
  ...PORTABLE_BUNDLE_OPTIONS,
  legalComments: "external",
  outfile: "bundle.mjs",
  // Nothing is written there, so an input of that name is not at risk.
  allowOverwrite: true,
} as const;

function optionsFingerprint(externals: readonly string[], portable: boolean, supplied: boolean): string {
  return createHash("sha256")
    .update(JSON.stringify(CONTROLLER_BUNDLE_OPTIONS))
    .update(`layout ${BUILD_LAYOUT}`)
    .update(portable ? `portable ${PORTABLE_LAYOUT}` : "")
    .update(supplied ? "supplied" : "")
    // The plugin set decides what is inlined just as the externals list does,
    // so it is part of how the output was built — and derived from the rules
    // themselves rather than a hand-bumped tag, which a change to the rule can
    // forget and then serve a bundle built the old way out of a
    // content-addressed cache.
    .update(pluginRuleDigest())
    .update("\n")
    .update(JSON.stringify([...externals].sort()))
    .digest("hex")
    .slice(0, 8);
}

/** The bare specifiers one build externalizes: the realm names plus every
 *  sibling library, sorted so the fingerprint is order-independent. */
function externalSpecifiers(libraries: readonly SiblingLibrary[]): string[] {
  return [...REALM_COLLAPSE_NAMES, ...libraries.map((l) => l.specifier)];
}

interface BuildIndexEntry {
  /** Absolute paths of every file the last build read, from esbuild's metafile. */
  inputs: string[];
  /** The inputs that put bytes into the bundle — what was not tree-shaken away,
   *  which the bill of materials attributes to packages. */
  contributors: string[];
  /** Signature of those inputs at build time: the build is current while it holds. */
  signature: string;
  /** The content entry the build is, named by {@link builtName}. */
  key: string;
}

/**
 * Whether this host can build a controller from source at all.
 *
 * Asked at *resolve* time, not at build time, so the absence of esbuild selects
 * the prebuilt `path=` file instead of failing the load. esbuild is an
 * **optional** dependency precisely so an install that skips optionals still runs
 * published artifacts — and a working copy that has run its build script has the
 * same prebuilt file sitting there. Deciding this lazily inside the build would
 * turn "no bundler" into a hard failure with a perfectly good bundle on disk.
 */
export async function canBuildFromSource(): Promise<boolean> {
  return (await loadEsbuild()) !== null;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Signature of an input set: each file's path, size and mtime, hashed together.
 * Stat rather than content because the set spans a whole dependency tree — a few
 * thousand stats cost less than the build they are avoiding, while reading every
 * byte would cost more.
 *
 * Returns `null` when any recorded input has disappeared, which is itself a
 * change: the caller rebuilds rather than trusting a signature computed over a
 * file set that no longer exists.
 */
async function signInputs(
  inputs: string[],
  externals: readonly string[],
  portable: boolean,
  supplied: boolean,
): Promise<string | null> {
  const stats = await Promise.all(
    inputs.map(async (file) => {
      try {
        const stat = await fs.stat(file);
        return `${file}\0${stat.size}\0${stat.mtimeMs}`;
      } catch {
        return null;
      }
    }),
  );
  if (stats.some((entry) => entry === null)) return null;
  return createHash("sha256")
    .update(optionsFingerprint(externals, portable, supplied))
    .update("\n")
    .update(stats.join("\n"))
    .digest("hex")
    .slice(0, 32);
}

function indexPath(cacheDir: string, entryFile: string): string {
  const id = createHash("sha256").update(entryFile).digest("hex").slice(0, 32);
  return path.join(cacheDir, `${id}.index.json`);
}

/** What the bundle `text` built from `entryFile` is named: two entry points never
 *  share a module, whatever they hold. */
function builtName(entryFile: string, text: string, notices: string): string {
  const name = createHash("sha256").update(entryFile).update("\0").update(text);
  return (notices === "" ? name : name.update("\0").update(notices)).digest("hex").slice(0, 32);
}

/**
 * Each build is its **own directory**, a content entry holding `bundle.mjs` — and,
 * for a portable build of code carrying notices, `bundle.mjs.LEGAL.txt`: the bundle
 * loader imports it from a linked entry holding the packages it imports
 * (`linked-entries.ts`), so nothing is ever written into this one.
 */
function bundleDir(cacheDir: string, key: string): string {
  return path.join(cacheDir, key);
}

function bundlePath(cacheDir: string, key: string): string {
  return path.join(bundleDir(cacheDir, key), "bundle.mjs");
}

/**
 * Every file the last build of `entryFile` actually read, from esbuild's own
 * metafile — the module's sources, the shared TS libraries it inlines, and its
 * dependency tree.
 *
 * Exported for watch mode, which needs exactly this set and cannot derive it:
 * the bundle's inputs are a graph, so watching the entry point's directory both
 * misses a shared library one directory over and sweeps in build output. Empty
 * before the first build, when there is nothing to be stale about yet.
 */
export async function lastBuildInputs(
  entryFile: string,
  cacheRoot: string,
): Promise<string[]> {
  const index = await readIndex(indexPath(path.join(cacheRoot, CACHE_DIR), entryFile));
  return index?.inputs ?? [];
}

async function readIndex(file: string): Promise<BuildIndexEntry | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8")) as BuildIndexEntry;
    return Array.isArray(parsed.inputs) &&
      Array.isArray(parsed.contributors) &&
      typeof parsed.signature === "string" &&
      typeof parsed.key === "string"
      ? parsed
      : null;
  } catch {
    return null;
  }
}

/** In-process single-flight per entry point — the cheap common case, on top of
 *  the cross-process safety the content-addressed path already provides. */
const buildsInFlight = new Map<string, Promise<string>>();

/**
 * Return the path of a current bundle for `entryFile`, building it if the cache
 * has none. Throws `ERR_CONTROLLER_BUILD_FAILED` when the source does not build —
 * that is broken user code and must surface, never fall through to another
 * candidate.
 */
export async function buildControllerFromSource(
  entryFile: string,
  cacheRoot: string,
  libraries: readonly SiblingLibrary[] = [],
  report?: ControllerWorkReporter,
  log?: Logger,
  portable = false,
  packages?: PackageSupply,
): Promise<string> {
  const cacheDir = path.join(cacheRoot, CACHE_DIR);
  const externals = externalSpecifiers(libraries);
  const index = await readIndex(indexPath(cacheDir, entryFile));
  if (index) {
    if ((await signInputs(index.inputs, externals, portable, packages !== undefined)) === index.signature) {
      const cached = bundlePath(cacheDir, index.key);
      if ((await pathExists(cached)) && (await holdBuild(bundleDir(cacheDir, index.key), log))) return cached;
    }
  }

  const flight = `${portable ? "portable" : "dev"}\0${packages ? "supplied" : ""}\0${entryFile}`;
  const inFlight = buildsInFlight.get(flight);
  if (inFlight) return inFlight;
  // Below the content-addressed cache and the in-flight gate: from here esbuild
  // really runs, which is the only branch worth reporting as a wait.
  await report?.("source-build");
  const work = build(entryFile, cacheDir, libraries, log, portable, packages).finally(() =>
    buildsInFlight.delete(flight),
  );
  buildsInFlight.set(flight, work);
  return work;
}

/**
 * The bundle for `entryFile` **and the file set that produced it**.
 *
 * The publish and release paths need both halves of one build: the bytes become
 * the module's controller layer, and the metafile inputs become the release
 * edge graph — which module's source got inlined into whose artifact. Asking for
 * them separately would either build twice or read an index written by a
 * different build.
 *
 * Unlike the loader's path there is **no fallthrough here**. A host without
 * esbuild raises `ControllerEnvMissingError` from the build, and this caller
 * must let it: selecting the prebuilt `path=` file instead would digest and ship
 * bytes other than the source it claims to be built from, which is the one
 * outcome the whole release design exists to prevent.
 *
 * `portable` builds the same code as it ships: nothing of where it was built in its
 * text, no comment, ASCII alone, and the notices of what it inlines in the file
 * `notices` names, when there are any. `packages` supplies what the installed tree
 * does not hold.
 */
export async function buildControllerBundle(
  entryFile: string,
  cacheRoot: string,
  libraries: readonly SiblingLibrary[] = [],
  options: { portable?: boolean; packages?: PackageSupply } = {},
): Promise<{ path: string; notices?: string; inputs: string[]; contributors: string[] }> {
  const bundle = await buildControllerFromSource(
    entryFile,
    cacheRoot,
    libraries,
    undefined,
    undefined,
    options.portable === true,
    options.packages,
  );
  const index = await readIndex(indexPath(path.join(cacheRoot, CACHE_DIR), entryFile));
  if (!index) {
    throw new RuntimeError(
      "ERR_CONTROLLER_BUILD_FAILED",
      `The build cache holds no index for "${entryFile}" after building it, so what the bundle ` +
        `inlines cannot be read. Remove ${path.join(cacheRoot, CACHE_DIR)} and run again.`,
    );
  }
  const notices = `${bundle}${BUNDLE_NOTICES_SUFFIX}`;
  return {
    path: bundle,
    ...((await pathExists(notices)) ? { notices } : {}),
    inputs: index.inputs,
    contributors: index.contributors,
  };
}

/**
 * Refuse a **subpath** of an externalized specifier.
 *
 * A module's library surface is one specifier and one entry point — subpaths are
 * deliberately not representable, since reproducing npm's `exports` map inside
 * the artifact would pull a package manager's resolution semantics into Telo. Left
 * alone, `@telorun/acme/content` matches no external, so esbuild inlines it and the
 * duplicated scope comes back silently. Marking `<specifier>/*` external instead
 * would trade that for a module-not-found on someone else's machine, so the
 * honest place to fail is the build.
 */
function rejectSubpathImports(libraries: readonly SiblingLibrary[]): import("esbuild").Plugin {
  return {
    name: "telo-library-subpath",
    setup(build) {
      for (const library of libraries) {
        const prefix = `${library.specifier}/`;
        build.onResolve({ filter: new RegExp(`^${escapeRegExp(prefix)}`) }, (args) => ({
          errors: [
            {
              text:
                `'${args.path}' imports a subpath of the module library '${library.specifier}'. ` +
                `A module exposes one entry point, so import '${library.specifier}' itself.`,
            },
          ],
        }));
      }
    },
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Leave a native binary out of the bundle, so a module that depends on one can
 * be bundled at all.
 *
 * A `.node` addon cannot be inlined into JavaScript — esbuild has no loader for
 * it, and the build fails on the file rather than on the import that reached
 * it, which reads as a defect in the bundler rather than as what it is. Two
 * shapes arrive here: a direct `./x.node`, and a bare package whose whole
 * content is one addon (`@napi-rs/canvas-linux-x64-gnu`), which a per-platform
 * loader `require`s from inside a `try`. Both stay external, exactly as the
 * npm-delivered path already treats them.
 *
 * **Externalizing does not make the package resolvable** — a published artifact
 * carries no `node_modules`, so whether the externalized specifier resolves at
 * run time depends on how the importer reaches it. A per-platform loader that
 * `require`s its candidates inside a `try` (the `@napi-rs/*` shape) never gets
 * there once the module has been told where its library is; a STATIC import of
 * a native package is hoisted and fails at load. Either way the remedy is the
 * same and the module's, not the bundler's: ship the library as a `native:`
 * entry and open it through `ctx.resolveNativeFile`. What this removes is a
 * build-time failure standing between the author and that remedy, and the log
 * line below is what tells them it happened.
 */
function nativeExternals(entryFile: string, log?: Logger): import("esbuild").Plugin {
  return {
    name: "telo-native-externals",
    setup(build) {
      build.onResolve({ filter: /\.node$/ }, () => ({ external: true }));
      // A bare specifier is only external when it really resolves to an addon;
      // asking esbuild to resolve it (with this plugin disabled, or the call
      // recurses) is the only way to know, and the answer is memoized because a
      // per-platform loader names a dozen of them in one file.
      //
      // Keyed by specifier AND the directory it was imported from, because one
      // name can resolve to different packages in one build — the first answer
      // is only right for the tree it was asked in.
      const decided = new Map<string, boolean>();
      const reported = new Set<string>();
      build.onResolve({ filter: /^[^./]/ }, async (args) => {
        if (args.pluginData === NATIVE_PROBE) return null;
        const key = `${args.resolveDir}\u0000${args.path}`;
        const cached = decided.get(key);
        if (cached === undefined) {
          const resolved = await build.resolve(args.path, {
            kind: args.kind,
            resolveDir: args.resolveDir,
            importer: args.importer,
            pluginData: NATIVE_PROBE,
          });
          decided.set(key, resolved.errors.length === 0 && resolved.path.endsWith(".node"));
        }
        if (!decided.get(key)) return null;
        // Named at the build that decided it. The externalized require only
        // resolves where a `node_modules` survives, so a published artifact
        // needs the module to ship the library itself — and an author who never
        // hears this learns it from a module-not-found in production instead.
        if (!reported.has(args.path)) {
          reported.add(args.path);
          log?.info("left a native package out of the controller bundle", {
            "telo.bundle.entry": entryFile,
            "telo.bundle.external": args.path,
            "telo.bundle.remedy":
              "a published artifact has no node_modules: ship the library as a native: entry and open it with ctx.resolveNativeFile",
          });
        }
        return { external: true };
      });
    },
  };
}

/** Marks this plugin's own resolution pass, so neither the `onResolve` hook above
 *  nor the package supply's answers the question it is asking. */
const NATIVE_PROBE = RESOLUTION_PROBE;

/**
 * Refuse a bundle that reached into a sibling module's source tree by any route
 * other than its declared specifier.
 *
 * The externals list only governs what the *entry's own* imports resolve to. A
 * relative path into a sibling's `src/`, or a transitive hop through a third
 * package, lands the sibling's source in this bundle regardless — one more copy
 * of a module scope, and nothing else would ever report it. The metafile is the
 * only place this is visible, so it is checked here, on both the load path and
 * the publish path, which share this builder.
 */
function assertNoInlinedSiblings(
  entryFile: string,
  inputs: string[],
  libraries: readonly SiblingLibrary[],
): void {
  assertNoUndeclaredSiblings(entryFile, inputs, libraries);
  const offenders = new Map<string, string[]>();
  for (const input of inputs) {
    for (const library of libraries) {
      if (!library.sourceDir) continue;
      const root = library.sourceDir.endsWith(path.sep)
        ? library.sourceDir
        : library.sourceDir + path.sep;
      if (!input.startsWith(root)) continue;
      const seen = offenders.get(library.specifier) ?? [];
      seen.push(input);
      offenders.set(library.specifier, seen);
    }
  }
  if (offenders.size === 0) return;
  const detail = [...offenders]
    .map(([specifier, files]) => `  ${specifier}: ${files.slice(0, 5).join(", ")}`)
    .join("\n");
  throw new RuntimeError(
    "ERR_CONTROLLER_BUILD_FAILED",
    `Controller bundle "${entryFile}" inlines source from a module it imports:\n${detail}\n` +
      `A module-owned library is resolved at load through the import graph, so its module scope ` +
      `is shared. Import it by its declared specifier instead of reaching into its files.`,
  );
}

/**
 * Refuse a bundle that inlined a module-owned library it never declared an import
 * for.
 *
 * The check above is derived from the `imports:` edges, so it is vacuous exactly
 * where the mistake is made: a module whose TypeScript imports `@telorun/acme`
 * while its manifest never says `Sql: ../sql`. Nothing externalizes the specifier,
 * the package manager resolves it, esbuild inlines it, and the duplicated module
 * scope this whole mechanism removes comes back with nothing to report it. The
 * analyzer cannot see TypeScript sources; the metafile is the only place this is
 * decidable, so it is decided here — on the run path and the publish path alike,
 * since both go through this builder.
 *
 * Detection needs no workspace registry: an input that is neither under this
 * module's own root nor inside a `node_modules` tree belongs to *some* other
 * module, and the nearest enclosing `telo.yaml` says which. A third-party
 * dependency always resolves inside a `node_modules` directory, so the probe skips
 * the overwhelming majority of inputs without a filesystem walk.
 */
function assertNoUndeclaredSiblings(
  entryFile: string,
  inputs: string[],
  libraries: readonly SiblingLibrary[],
): void {
  const declared = new Set(libraries.map((library) => library.specifier));
  // esbuild names an input by its real path, whatever link the module was reached through.
  const ownRoots = [entryFile, realpathSync(entryFile)].map((entry) => nearestModuleRoot(path.dirname(entry)));
  const offenders = new Map<string, { root: string; files: string[] }>();

  for (const input of inputs) {
    if (input.includes(`${path.sep}node_modules${path.sep}`)) continue;
    if (ownRoots.some((own) => own && isUnder(input, own))) continue;
    const root = nearestModuleRoot(path.dirname(input));
    if (!root) continue;
    for (const candidate of libraryCandidatesOf(root)) {
      // A declared specifier is the other check's business — it reports the same
      // file with the instruction that fits (import it properly, not add it).
      if (declared.has(candidate.specifier) || !candidate.localPath) continue;
      if (!isUnder(input, path.dirname(path.resolve(root, candidate.localPath)))) continue;
      const seen = offenders.get(candidate.specifier) ?? { root, files: [] };
      seen.files.push(input);
      offenders.set(candidate.specifier, seen);
    }
  }
  if (offenders.size === 0) return;

  const detail = [...offenders]
    .map(
      ([specifier, { root, files }]) =>
        `  ${specifier} (${root}): ${files.slice(0, 5).join(", ")}`,
    )
    .join("\n");
  throw new RuntimeError(
    "ERR_CONTROLLER_BUILD_FAILED",
    `Controller bundle "${entryFile}" inlines a module-owned library it does not import:\n` +
      `${detail}\n` +
      `Declare that module in this one's \`imports:\` — the kernel then resolves the specifier ` +
      `to its own entry point at load, so the library is one module scope. Undeclared, it is ` +
      `copied into this bundle and any state it keeps becomes a second copy.`,
  );
}

function isUnder(file: string, dir: string): boolean {
  const root = dir.endsWith(path.sep) ? dir : dir + path.sep;
  return file.startsWith(root);
}

/** Nearest ancestor directory holding a `telo.yaml` — the module a file belongs
 *  to. Memoized per directory: a bundle's inputs cluster into a handful of trees,
 *  and the walk is otherwise repeated per file. */
const moduleRoots = new Map<string, string | undefined>();
function nearestModuleRoot(from: string): string | undefined {
  const cached = moduleRoots.get(from);
  if (cached !== undefined || moduleRoots.has(from)) return cached;
  let dir = from;
  for (;;) {
    if (existsSync(path.join(dir, DEFAULT_MANIFEST_FILENAME))) {
      moduleRoots.set(from, dir);
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      moduleRoots.set(from, undefined);
      return undefined;
    }
    dir = parent;
  }
}

/** The `library:` candidates a module declares, read once per module root. An
 *  unreadable or malformed manifest contributes none: this check exists to report
 *  an inlined library, and the analyzer is what reports a broken manifest. */
const moduleLibraries = new Map<string, LibraryCandidate[]>();
function libraryCandidatesOf(root: string): LibraryCandidate[] {
  const cached = moduleLibraries.get(root);
  if (cached) return cached;
  let candidates: LibraryCandidate[] = [];
  try {
    candidates = readOwnerManifest(
      readFileSync(path.join(root, DEFAULT_MANIFEST_FILENAME), "utf8"),
    ).library;
  } catch {
    candidates = [];
  }
  moduleLibraries.set(root, candidates);
  return candidates;
}

/** The code of a bundle as it ships, and every notice of what it inlines: the file
 *  esbuild wrote them to, those it left inside an expression, and `beside`, those
 *  standing beside an inlined file. */
async function portableBundle(
  entryFile: string,
  code: string,
  legal: string,
  inputs: readonly string[],
  beside: string,
): Promise<{ code: string; notices: string }> {
  // Loaded here, so a run that builds nothing to ship never loads a parser.
  const { legalCommentsOf, shippedJavaScript } = await import("./shipped-javascript.js");
  try {
    // The respelling reads comments, so it comes before the cut.
    const spelled = portableBundleText(code, inputs, (input) => path.resolve(input));
    return {
      code: shippedJavaScript(spelled),
      notices: joinNotices([legal, ...legalCommentsOf(spelled), beside]),
    };
  } catch (err) {
    throw new RuntimeError(
      "ERR_CONTROLLER_BUILD_FAILED",
      `The bundle built from "${entryFile}" could not be read to cut its comments: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
}

async function build(
  entryFile: string,
  cacheDir: string,
  libraries: readonly SiblingLibrary[],
  log: Logger | undefined,
  portable: boolean,
  packages: PackageSupply | undefined,
): Promise<string> {
  const esbuild = await loadEsbuild();
  if (!esbuild) {
    // Explicit rather than a silent fallthrough: esbuild is an *optional*
    // dependency precisely so a production install that skips optionals still
    // loads published artifacts, which ship prebuilt bundles. Only building a
    // local module from source needs it, and that case has to say so.
    throw new ControllerEnvMissingError(
      `Cannot build controller from source "${entryFile}": esbuild is not installed. ` +
        `Building a local module's controller needs it; a published module ships a ` +
        `prebuilt bundle and does not.`,
    );
  }

  const externals = externalSpecifiers(libraries);
  let built: import("esbuild").BuildResult<{ write: false; metafile: true }>;
  try {
    built = await esbuild.build({
      ...CONTROLLER_BUNDLE_OPTIONS,
      // esbuild's options are mutable arrays; the shared constant is `as const`
      // so it cannot be edited in place by one caller and read by another.
      external: externals,
      conditions: [...CONTROLLER_BUNDLE_OPTIONS.conditions],
      plugins: [
        rejectSubpathImports(libraries),
        nativeExternals(entryFile, log),
        ...(packages ? [packageSupplyPlugin(packages)] : []),
      ],
      entryPoints: [entryFile],
      ...(portable ? PORTABLE_CONTROLLER_OPTIONS : {}),
      // The metafile's paths are resolved below against the working directory now; esbuild's own default is the one
      // the process had when it was loaded.
      absWorkingDir: process.cwd(),
      write: false,
      metafile: true,
      logLevel: "silent",
    });
  } catch (err) {
    throw new RuntimeError(
      "ERR_CONTROLLER_BUILD_FAILED",
      `Failed to build controller from source "${entryFile}":\n` +
        (err instanceof Error ? err.message : String(err)),
    );
  }

  const legal = built.outputFiles.find((file) => file.path.endsWith(BUNDLE_NOTICES_SUFFIX));
  const [output, ...others] = built.outputFiles.filter((file) => file !== legal);
  // Named an output, esbuild writes a stylesheet beside it where it would have refused the import.
  if (others.length > 0) {
    throw new RuntimeError(
      "ERR_CONTROLLER_BUILD_FAILED",
      `Controller source "${entryFile}" builds more than code: ` +
        `${others.map((file) => path.basename(file.path)).join(", ")}. A controller cannot import a stylesheet.`,
    );
  }
  if (!output) {
    throw new RuntimeError(
      "ERR_CONTROLLER_BUILD_FAILED",
      `esbuild produced no output for controller source "${entryFile}"`,
    );
  }

  // Absolute, so the signature is independent of the working directory the next
  // kernel happens to run from.
  const inputs = Object.keys(built.metafile.inputs).map((rel) => path.resolve(rel));
  const contributors = contributingInputs(built.metafile).map((rel) => path.resolve(rel));
  assertNoInlinedSiblings(entryFile, inputs, libraries);
  const beside = portable ? noticesBeside(contributors) : { files: [], text: "" };
  const { code: text, notices } = portable
    ? await portableBundle(entryFile, output.text, legal?.text ?? "", Object.keys(built.metafile.inputs), beside.text)
    : { code: output.text, notices: "" };
  inputs.push(...beside.files);
  const key = builtName(entryFile, text, notices);
  // An input gone since the build leaves it current for nobody.
  const signature = (await signInputs(inputs, externals, portable, packages !== undefined)) ?? "";
  const dir = bundleDir(cacheDir, key);
  await fs.mkdir(cacheDir, { recursive: true });
  const publish = () =>
    publishCacheDirectory(dir, async (partial) => {
      await fs.writeFile(path.join(partial, "bundle.mjs"), text);
      if (notices !== "") await fs.writeFile(path.join(partial, `bundle.mjs${BUNDLE_NOTICES_SUFFIX}`), notices);
    });
  if (!(await pathExists(dir))) await publish();
  // An old copy reclaimed between the look and the mark is published again.
  if (!(await holdBuild(dir, log))) {
    await publish();
    await holdBuild(dir, log);
  }
  // Index last: a reader that finds it trusts the bundle it names to be on disk.
  const index = indexPath(cacheDir, entryFile);
  const superseded = (await readIndex(index))?.key;
  await replaceBuildIndex({
    familyDir: cacheDir,
    indexFile: index,
    content: JSON.stringify({ inputs, contributors, signature, key } satisfies BuildIndexEntry),
    ...(superseded !== undefined && superseded !== key ? { superseded } : {}),
    ...(log ? { log } : {}),
  });
  return bundlePath(cacheDir, key);
}
