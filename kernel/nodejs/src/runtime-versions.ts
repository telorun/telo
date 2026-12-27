import { createHash } from "crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "fs";
import { createRequire } from "module";
import * as path from "path";
import { fileURLToPath } from "url";

/**
 * The versions the kernel's on-disk caches are keyed by, and the one rule that
 * keeps those keys honest.
 *
 * Two caches embed a version in their key so that upgrading the code that built
 * an entry invalidates it: the analysis stamp embeds the kernel's and the
 * analyzer's, and a compiled validator embeds ajv's, ajv-formats' and re2js'. Both used
 * to read the version out of a `package.json` at runtime and fall back to the
 * string `unknown` when they could not — which turned an unanswerable question
 * into a cache key that every version agrees on, so entries built by one version
 * were served to another. That is the failure a single-file executable makes
 * permanent (there is no `package.json` on disk to read at all), but nothing
 * about it is specific to one distribution.
 *
 * So: **a version that cannot be determined is never used as a key.**
 * `readVersion` returns `undefined` rather than a placeholder, and a cache whose
 * key is undefined neither reads nor writes — it misses, loudly, once.
 *
 * In a build that can know the answer ahead of time, it is baked in:
 * `__TELO_BAKED_VERSIONS__` is replaced at build time with a literal, so the
 * question is never asked at runtime. Everywhere else — an npm install, a
 * checkout run through Bun with no build step — the disk read stays the normal
 * path.
 */

declare const __TELO_BAKED_VERSIONS__: Record<string, string> | undefined;

const baked: Record<string, string> =
  typeof __TELO_BAKED_VERSIONS__ === "object" && __TELO_BAKED_VERSIONS__ !== null
    ? __TELO_BAKED_VERSIONS__
    : {};

const kernelRequire = createRequire(import.meta.url);

/** Read a dependency's version, or `undefined` when it cannot be determined.
 *
 *  The fast path is `require("<pkg>/package.json")`, which fails with
 *  `ERR_PACKAGE_PATH_NOT_EXPORTED` for a package whose `exports` map does not
 *  list it — common enough that a filesystem walk up from the package's main
 *  entry is the fallback rather than an admission of defeat. `through` names the
 *  package whose own dependency `spec` is. */
export function readVersion(spec: string, through?: string): string | undefined {
  if (baked[spec]) return baked[spec];
  let localRequire = kernelRequire;
  if (through !== undefined) {
    // A dependency of a dependency resolves only from the package that declares it.
    try {
      localRequire = createRequire(kernelRequire.resolve(`${through}/package.json`));
    } catch {
      return undefined;
    }
  }
  try {
    const pkg = localRequire(`${spec}/package.json`) as { version?: unknown };
    if (typeof pkg.version === "string") return pkg.version;
  } catch {
    // Restricted exports — fall through to the filesystem walk.
  }
  try {
    const entry = localRequire.resolve(spec);
    const expected = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
    let dir = path.dirname(entry);
    while (dir !== path.dirname(dir)) {
      try {
        const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf-8")) as {
          name?: unknown;
          version?: unknown;
        };
        // Guard against the interior package.json some packages stamp into
        // `dist/`: only the one naming the package itself carries its version.
        if (pkg.name === expected) {
          return typeof pkg.version === "string" ? pkg.version : undefined;
        }
      } catch {
        // Not at the package root yet — keep walking.
      }
      dir = path.dirname(dir);
    }
  } catch {
    // Not installed.
  }
  return undefined;
}

/** A package whose version a kernel cache key reads, and the package it resolves
 *  through when it is a dependency of a dependency. */
export interface CacheKeyPackage {
  readonly name: string;
  readonly through?: string;
}

/**
 * Every package whose version a kernel cache key reads — the analysis stamp, the
 * parsed-YAML cache and the compiled validators. The one list: a reader asks for a
 * version through {@link readCacheKeyVersion}, and a build that bakes the versions
 * (the CLI's bundle, the single-file executable) bakes exactly these, so a key read at runtime is
 * never one the build left unknown. The kernel's own version is read by position
 * ({@link readKernelVersion}).
 */
export const CACHE_KEY_PACKAGES: readonly CacheKeyPackage[] = [
  { name: "@telorun/analyzer" },
  { name: "@telorun/templating" },
  { name: "yaml" },
  { name: "ajv" },
  { name: "ajv-formats" },
  { name: "re2js", through: "@telorun/cel" },
];

/** The version of a package {@link CACHE_KEY_PACKAGES} lists, or `undefined` when
 *  it cannot be determined. */
export function readCacheKeyVersion(name: string): string | undefined {
  const entry = CACHE_KEY_PACKAGES.find((each) => each.name === name);
  if (!entry) throw new Error(`'${name}' is not a cache-key package; add it to CACHE_KEY_PACKAGES`);
  return readVersion(entry.name, entry.through);
}

/** The kernel's own version. `createRequire` cannot resolve
 *  `@telorun/kernel/package.json` from inside the kernel package itself (the
 *  self-reference loops in some node_modules layouts), so it is read by
 *  position: two levels up from `dist/`. */
export function readKernelVersion(): string | undefined {
  if (baked["@telorun/kernel"]) return baked["@telorun/kernel"];
  try {
    const url = new URL("../package.json", import.meta.url);
    const pkg = JSON.parse(readFileSync(fileURLToPath(url), "utf-8")) as { version?: unknown };
    if (typeof pkg.version === "string") return pkg.version;
  } catch {
    // Not on disk — a bundled kernel bakes the value instead.
  }
  return undefined;
}

/**
 * A digest of the code of every Telo package this kernel runs from a source
 * checkout, or `undefined` when it runs from an install or a published build.
 *
 * A checkout's package versions stay fixed while its code changes, so a key of
 * versions alone serves a verdict that the edited code would no longer give. In a
 * checkout the key also covers the kernel and every `@telorun/*` package it
 * reaches through a link rather than an install: each one's `package.json`,
 * `src/` and `dist/`, by path, size and modification time. A bundle built from a
 * checkout bakes the digest of its own text as `checkout`; a published one bakes none.
 */
let checkoutFingerprint: { value: string | undefined } | undefined;
export function readCheckoutFingerprint(): string | undefined {
  if (Object.keys(baked).length > 0) return baked["checkout"];
  checkoutFingerprint ??= {
    value: checkoutFingerprintOf(realpathSync(fileURLToPath(new URL("..", import.meta.url)))),
  };
  return checkoutFingerprint.value;
}

/** {@link readCheckoutFingerprint} for the package at `root`, unmemoized. */
export function checkoutFingerprintOf(root: string): string | undefined {
  if (!inCheckout(root)) return undefined;
  const roots = new Set([root]);
  for (const each of roots) {
    for (const name of telorunDependencies(each)) {
      const found = installedRoot(each, name);
      if (found && inCheckout(found)) roots.add(found);
    }
  }
  const hash = createHash("sha256");
  for (const each of [...roots].sort()) {
    hash.update(`${packageName(each)}\0`);
    const files: string[] = [];
    for (const top of ["package.json", "src", "dist"]) collectFiles(each, top, files);
    for (const file of files.sort()) {
      const stat = statSync(path.join(each, file));
      hash.update(`${file}\0${stat.size}\0${stat.mtimeMs}\0`);
    }
  }
  return hash.digest("hex");
}

function inCheckout(root: string): boolean {
  return !root.split(path.sep).includes("node_modules");
}

function readPackageJson(root: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8")) as Record<string, unknown>;
}

function packageName(root: string): string {
  const name = readPackageJson(root).name;
  return typeof name === "string" ? name : root;
}

function telorunDependencies(root: string): string[] {
  const pkg = readPackageJson(root);
  const names = new Set<string>();
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = pkg[field];
    if (deps && typeof deps === "object") {
      for (const name of Object.keys(deps)) if (name.startsWith("@telorun/")) names.add(name);
    }
  }
  return [...names];
}

/** Where `name` resolves from `root`, by Node's `node_modules` walk. */
function installedRoot(root: string, name: string): string | undefined {
  for (let dir = root; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return realpathSync(candidate);
    if (dir === path.dirname(dir)) return undefined;
  }
}

function collectFiles(root: string, relative: string, into: string[]): void {
  const full = path.join(root, relative);
  if (!existsSync(full)) return;
  if (!statSync(full).isDirectory()) {
    into.push(relative);
    return;
  }
  for (const entry of readdirSync(full)) {
    if (entry === "node_modules") continue;
    collectFiles(root, path.join(relative, entry), into);
  }
}

/**
 * Report, once per process per cache, that a version could not be determined
 * and the cache is therefore disabled.
 *
 * Once rather than per entry: the condition is a property of the installation,
 * not of the entry being compiled, and one line per validator was how the same
 * class of failure went unnoticed before.
 */
const reported = new Set<string>();
export function reportUndeterminableVersion(
  cache: string,
  packages: ReadonlyArray<string>,
  report: (message: string) => void,
): void {
  if (reported.has(cache)) return;
  reported.add(cache);
  report(
    `telo: the ${cache} cache is disabled because the installed version of ${packages.join(
      " / ",
    )} could not be determined. Entries are neither read nor written, because a cache key that says "unknown" is shared by every version and would serve one version's entry to another.`,
  );
}
