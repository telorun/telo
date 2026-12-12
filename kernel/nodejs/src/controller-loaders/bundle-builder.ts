import { NOOP_LOGGER, type Logger } from "@telorun/sdk";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { temporaryName } from "../cache-entries.js";
import { hostEnv } from "../host-env.js";
import { REALM_COLLAPSE_NAMES } from "./realm.js";
import { loadEsbuild } from "./esbuild-runtime.js";

/**
 * Transparent controller bundling: collapse a controller's loose `node_modules`
 * dependency tree into one esbuild bundle so cold-start import reads a single
 * file instead of hundreds of small ones (the k8s cold-FS latency this targets).
 *
 * The PURL never changes — bundling is a load-time cache over npm resolution, not
 * a delivery format. {@link tryBuildControllerBundle} is a pure accelerator: it
 * returns a bundle path on success, or `null` (→ caller imports the loose entry)
 * whenever bundling can't or shouldn't run, and never throws.
 *
 * The bundle is written **next to its entry file** (inside the package), so its
 * externalized bare imports (`@telorun/sdk`, native packages like
 * `better-sqlite3`) resolve at runtime through the exact same `node_modules`
 * walk-up the loose entry would — wherever the dep is hoisted or nested.
 *
 * On by default; `TELO_CONTROLLER_BUNDLE=0` (or false/no/off) is a kill-switch
 * that forces loose imports. Safe to leave on: it applies only to real (copied)
 * installs — symlinked `local_path` dev installs are skipped — and any build
 * failure falls back to the loose import.
 */
const BUNDLE_PREFIX = ".telobundle.";

function bundlingEnabled(): boolean {
  const v = hostEnv().TELO_CONTROLLER_BUNDLE?.trim().toLowerCase();
  return !(v === "0" || v === "false" || v === "no" || v === "off");
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

function sanitize(s: string): string {
  return s.replace(/[^a-zA-Z0-9._-]/g, "_");
}

/** Extensions of a package's own relative modules that are externalized (kept a
 *  single loose copy) rather than inlined per controller bundle. TS extensions
 *  are included because published modules are loaded from their `src/*.ts` under
 *  a TS-aware runtime (Bun), so the shared `.ts` file must keep one identity. */
const EXTERNALIZABLE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"]);

async function realpathOrNull(p: string): Promise<string | null> {
  try {
    return await fs.realpath(p);
  } catch {
    return null;
  }
}

function isUnder(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Directory of the nearest `package.json` at or above `entryFile` — the
 *  controller's own installed package root. Used to scope which relative imports
 *  are the package's OWN modules (externalized to stay shared) versus a bundled
 *  dependency's internals (inlined). Null if none is found. */
async function packageRootOf(entryFile: string): Promise<string | null> {
  let dir = path.dirname(entryFile);
  for (;;) {
    if (await pathExists(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

const typeModuleCache = new Map<string, boolean>();

/** Whether `entryFile` is an ES module: `.mjs` / non-`.js` (e.g. `.ts`) yes,
 *  `.cjs` no, `.js` per the nearest `package.json` `"type"`. */
async function isEsmEntry(entryFile: string): Promise<boolean> {
  const ext = path.extname(entryFile).toLowerCase();
  if (ext === ".mjs") return true;
  if (ext === ".cjs") return false;
  if (ext !== ".js") return true; // .ts and friends — authored as ESM
  const dir = path.dirname(entryFile);
  const cached = typeModuleCache.get(dir);
  if (cached !== undefined) return cached;
  let isModule = false;
  let d = dir;
  for (;;) {
    const pj = path.join(d, "package.json");
    if (await pathExists(pj)) {
      try {
        isModule = JSON.parse(await fs.readFile(pj, "utf8")).type === "module";
      } catch {
        /* unreadable package.json → treat as CJS (skip bundling) */
      }
      break;
    }
    const parent = path.dirname(d);
    if (parent === d) break;
    d = parent;
  }
  typeModuleCache.set(dir, isModule);
  return isModule;
}


/**
 * Build — or reuse a cached — single-file bundle of `entryFile`, written beside
 * the entry inside an install root that is not yet published (the npm loader
 * builds it before renaming the root into place), so the bundle's externalized bare
 * imports (`@telorun/sdk`, native packages) resolve through the entry's own
 * `node_modules` walk-up. Built from the pinned `name@version` package, so the
 * same controller yields the same bundle in every environment — parity by
 * construction.
 *
 * Returns `null` (caller falls back to the loose entry import) when: bundling is
 * disabled, the install is a symlinked source checkout, esbuild isn't installed,
 * the package dir is read-only (baked runtime), or the build fails (an
 * unbundleable controller).
 */
export async function tryBuildControllerBundle(
  installRoot: string,
  entryFile: string,
  log: Logger = NOOP_LOGGER,
): Promise<string | null> {
  const bundleFile = await bundleFileFor(installRoot, entryFile);
  if (!bundleFile) return null;

  if (await usableCachedBundle(bundleFile)) return bundleFile;

  // Single-flight per bundle file within the process: a test run spawns many
  // kernels sharing one install root, so concurrent loads of the same controller
  // would otherwise each launch an esbuild over the same output.
  const inFlight = buildsInFlight.get(bundleFile);
  if (inFlight) return inFlight;
  const work = buildBundle(bundleFile, entryFile, log).finally(() =>
    buildsInFlight.delete(bundleFile),
  );
  buildsInFlight.set(bundleFile, work);
  return work;
}

/**
 * The bundle a published install root holds for `entryFile`, or `null` when it
 * holds none — bundling disabled, the entry not bundleable, or the build having
 * fallen back to the loose import. Reads only: a published root is never
 * written, so a missing bundle stays missing and the loose entry is imported.
 */
export async function publishedControllerBundle(
  installRoot: string,
  entryFile: string,
): Promise<string | null> {
  const bundleFile = await bundleFileFor(installRoot, entryFile);
  return bundleFile && (await usableCachedBundle(bundleFile)) ? bundleFile : null;
}

/** Where the bundle of `entryFile` lives inside `installRoot`, or `null` when it
 *  is not bundled at all. */
async function bundleFileFor(installRoot: string, entryFile: string): Promise<string | null> {
  if (!bundlingEnabled()) return null;

  // Only bundle a *real* install (the package physically copied under the install
  // root). A `local_path` / `file:` dep is symlinked to its source checkout, so
  // its entry's realpath escapes the install root — writing "next to the entry"
  // there would land bundles in the committed source tree. Dev runs that way
  // simply skip bundling (loose import); the production bake is a real install.
  const realEntry = await realpathOrNull(entryFile);
  const realRoot = await realpathOrNull(installRoot);
  if (!realEntry || !realRoot || !isUnder(realEntry, realRoot)) return null;

  // Only bundle ESM entries. esbuild's ESM output preserves named exports, so a
  // bundled ESM controller has the same `create`/`register` shape as the loose
  // one. A CJS entry, by contrast, bundles to `{ default }` only (esbuild does
  // not lift CJS named exports), which the loader would reject — so skip it and
  // let the loose import (where Node synthesizes the named exports) handle it.
  if (!(await isEsmEntry(realEntry))) return null;

  // Beside the entry, so the bundle's externalized imports resolve through the
  // entry's own node_modules walk-up (native deps may be nested under the
  // controller package, not hoisted to the install root).
  return path.join(path.dirname(realEntry), `${BUNDLE_PREFIX}${sanitize(path.basename(realEntry))}.mjs`);
}

const buildsInFlight = new Map<string, Promise<string | null>>();
/** A bundle that anchors path resolution to its own directory (esbuild rewrites
 *  `__dirname`/`__filename` to `import.meta.url`) can't be safely relocated.
 *  Tested against esbuild's raw output only — the {@link REQUIRE_BANNER} (which
 *  also names `import.meta.url`) is prepended after this guard, so it never trips
 *  it. */
const DIR_RELATIVE = /import\.meta\.url|\b__dirname\b|\b__filename\b/;

/** Prepended to every ESM bundle: defines `require` in the module scope so
 *  esbuild's `__require` shim (emitted for `require(...)` calls inside bundled
 *  CJS deps) falls through to the real require instead of throwing
 *  "Dynamic require of X is not supported" — which it would in a `.mjs` ESM
 *  module, where `require` is otherwise undefined. */
const REQUIRE_BANNER =
  'import { createRequire as __teloCreateRequire } from "node:module";\n' +
  "const require = __teloCreateRequire(import.meta.url);\n";

/** A bundle is usable only when its `.ok` sidecar is present — written once
 *  after the build passed the safety guard. Checking the marker (two stats)
 *  avoids re-reading the whole bundle on every load. A bundle without its marker
 *  is not one, and the loose entry is imported. */
async function usableCachedBundle(bundleFile: string): Promise<boolean> {
  return (await pathExists(okMarker(bundleFile))) && (await pathExists(bundleFile));
}

function okMarker(bundleFile: string): string {
  return `${bundleFile}.ok`;
}

async function buildBundle(
  bundleFile: string,
  entryFile: string,
  log: Logger,
): Promise<string | null> {
  if (await usableCachedBundle(bundleFile)) return bundleFile;

  const esbuild = await loadEsbuild();
  if (!esbuild) return null; // esbuild not installed → loose import

  // Build in memory, then write to a unique temp and atomically rename into
  // place — so a cross-process race never leaves a half-written bundle for a
  // concurrent reader (or a concurrent build) to import.
  const tmpFile = temporaryName(bundleFile);
  try {
    const result = await esbuild.build({
      entryPoints: [entryFile],
      outfile: bundleFile,
      bundle: true,
      format: "esm",
      platform: "node",
      logLevel: "silent",
      write: false,
      plugins: [nativeExternalsPlugin(path.dirname(bundleFile), await packageRootOf(entryFile))],
    });
    const out = result.outputFiles?.[0];
    if (!out) return null;
    // A flattened bundle that resolves paths relative to its own directory is
    // unsafe: a deep dep locating a sibling asset (e.g. a server module's
    // `${__dirname}/js/standalone.js`) would miss it at the bundle's new
    // location. esbuild rewrites `__dirname`/`__filename` to `import.meta.url`,
    // so its presence flags this — fall back to the loose import for those.
    if (DIR_RELATIVE.test(out.text)) {
      log.trace("controller bundling skipped", {
        "telo.bundle.entry": entryFile,
        "telo.bundle.reason": "directory-relative asset resolution",
      });
      return null;
    }
    await fs.writeFile(tmpFile, REQUIRE_BANNER + out.text);
    await fs.rename(tmpFile, bundleFile);
    // Marker written last: its presence means "this bundle built and passed the
    // safety guard", so cache hits trust it without re-reading the bundle.
    await fs.writeFile(okMarker(bundleFile), "").catch(() => {});
    return bundleFile;
  } catch (err) {
    // Previously gated behind an ad-hoc TELO_BUNDLE_DEBUG env var — a second,
    // undeclared configuration channel of exactly the kind D6 forbids. It is now
    // an ordinary trace-level record, so raising `logging.level` reveals it.
    log.trace("controller bundling skipped", {
      "telo.bundle.entry": entryFile,
    }, { error: err });
    await fs.rm(tmpFile, { force: true }).catch(() => {});
    return null; // unbundleable controller → loose import
  }
}

/**
 * esbuild plugin deciding which bare imports stay external rather than inline:
 *  - `@telorun/*` framework packages — the shared runtime (incl. the realm
 *    `@telorun/sdk`, whose `Stream`/`InvokeError` identity must be the kernel's
 *    copy); inlining them is both wrong (duplicates the runtime per controller)
 *    and impossible (the kernel pulls in esbuild's unbundleable API);
 *  - `esbuild` — a build tool, never part of a controller;
 *  - native packages — ship a `.node` and can't be inlined;
 *  - packages not present in the install (optional deps like `pg-native`) —
 *    externalized so the build succeeds and the runtime require behaves exactly
 *    as it would loose (the controller's own try/catch handles the absence).
 * Everything else (the controller's own files + third-party JS) inlines.
 */
function nativeExternalsPlugin(bundleDir: string, pkgRoot: string | null): import("esbuild").Plugin {
  const realm = new Set(REALM_COLLAPSE_NAMES);
  const decided = new Map<string, boolean>();
  return {
    name: "telo-native-externals",
    setup(build) {
      // A direct `.node` binary import can never be bundled.
      build.onResolve({ filter: /\.node$/ }, () => ({ external: true }));
      // Keep the controller PACKAGE's OWN modules loose (its relative imports)
      // rather than inlining them. A package's controllers are bundled per-entry
      // (one bundle per `create`/`register` file), so inlining a shared relative
      // module (e.g. a class definition plus process-local state used by several
      // controllers) would give EACH controller bundle a private copy:
      // `instanceof` across the package's controllers fails and shared state
      // splits. Externalizing leaves the module a loose file, so Node loads one
      // shared copy across every controller of the package — the intra-package
      // analogue of the `@telorun/*` realm externalization below. Bundling still
      // collapses the `node_modules` tree (the cold-start target).
      //
      // Scope is deliberate: ONLY the controller package's own files, resolved to
      // a real, runtime-loadable JS file, are externalized.
      //  - A relative import inside an inlined `node_modules` dependency stays
      //    bundled — its path isn't relative to our bundle, and it's not a
      //    cross-controller shared module (`pkgRoot` gate).
      //  - We externalize the RESOLVED file, not the source specifier, because a
      //    compiled `./x.js` may not be a valid Node-ESM path on its own
      //    (extension / index / `../shared` layout esbuild resolves but Node
      //    doesn't); a non-JS target (a `.ts` source with no built `.js`) is left
      //    to inline so esbuild transpiles it rather than emitting an unloadable
      //    import. `pluginData` guards recursion into our own resolver.
      build.onResolve({ filter: /^\.\.?(\/|$)/ }, async (args) => {
        if (!pkgRoot || args.kind === "entry-point") return null;
        if ((args.pluginData as { teloResolving?: boolean } | undefined)?.teloResolving) return null;
        const resolved = await build.resolve(args.path, {
          kind: args.kind,
          resolveDir: args.resolveDir,
          importer: args.importer,
          pluginData: { teloResolving: true },
        });
        if (resolved.errors.length > 0 || !resolved.path || resolved.namespace !== "file") {
          return null; // unresolvable / virtual module → inline (esbuild default)
        }
        // Own-package file only: under pkgRoot and not inside a nested dependency.
        const relToPkg = path.relative(pkgRoot, resolved.path);
        if (relToPkg.startsWith("..") || path.isAbsolute(relToPkg)) return null;
        if (relToPkg.split(path.sep).includes("node_modules")) return null;
        // Must be a runtime-loadable module; otherwise inline (transpile). The
        // loose file is loaded by the SAME runtime as this bundle — and a package
        // shipped as `.ts` source (loaded via Bun) has `.ts` entries, so a `.ts`
        // sibling resolves for that runtime too. TS extensions MUST be
        // externalized, not inlined: inlining gives each controller its own copy
        // of a shared module (e.g. record-stream's `journal`), splitting
        // `instanceof` / process-local state across the package's controllers.
        const ext = path.extname(resolved.path).toLowerCase();
        if (!EXTERNALIZABLE_EXTENSIONS.has(ext)) return null;
        const rel = path.relative(bundleDir, resolved.path).split(path.sep).join("/");
        return { path: rel.startsWith(".") ? rel : `./${rel}`, external: true };
      });
      // Bare specifiers only (paths starting with `.` or `/` are relative/absolute).
      build.onResolve({ filter: /^[^./]/ }, async (args) => {
        if (path.isAbsolute(args.path)) return null;
        const top = topPackage(args.path);
        // Realm names (the identity-critical set realm.ts owns) plus the rest of
        // the `@telorun/*` framework and esbuild itself — never inline these.
        if (realm.has(top) || top.startsWith("@telorun/") || top === "esbuild") {
          return { external: true };
        }
        const pkgDir = findPackageDir(top, args.resolveDir);
        if (!pkgDir) return { external: true }; // missing/optional dep → behave as loose
        let isNative = decided.get(pkgDir);
        if (isNative === undefined) {
          isNative = await detectNative(pkgDir);
          decided.set(pkgDir, isNative);
        }
        return isNative ? { external: true } : null;
      });
    },
  };
}

/** Top-level package of a bare specifier: `@scope/x/y` → `@scope/x`, `a/b` → `a`. */
function topPackage(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Nearest `node_modules/<pkgName>` walking up from `fromDir`, or null. */
function findPackageDir(pkgName: string, fromDir: string): string | null {
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, "node_modules", ...pkgName.split("/"));
    if (existsSync(path.join(candidate, "package.json"))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** A package is native if it ships prebuilt binaries / a build output, or its
 *  manifest declares a node-gyp / prebuild-style native build. */
async function detectNative(pkgDir: string): Promise<boolean> {
  if (await pathExists(path.join(pkgDir, "prebuilds"))) return true;
  if (await pathExists(path.join(pkgDir, "build", "Release"))) return true;
  try {
    const pj = JSON.parse(await fs.readFile(path.join(pkgDir, "package.json"), "utf8"));
    if (pj.gypfile || pj.binary) return true;
    const scripts = pj.scripts ?? {};
    const installish = `${scripts.preinstall ?? ""} ${scripts.install ?? ""} ${scripts.postinstall ?? ""}`;
    if (/node-gyp|prebuild-install|node-pre-gyp|node-gyp-build|cmake-js/.test(installish)) return true;
  } catch {
    // unreadable package.json — treat as non-native; esbuild surfaces real errors
  }
  return false;
}
