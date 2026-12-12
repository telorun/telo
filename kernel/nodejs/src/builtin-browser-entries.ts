import { builtinBrowserEntries, type BuiltinBrowserEntry } from "@telorun/analyzer";
import { RuntimeError, type BrowserEntryFiles, type Logger } from "@telorun/sdk";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import * as path from "node:path";

import { browserEntryFilesIn } from "./browser-entry-resolution.js";
import {
  BROWSER_SIBLINGS_SUFFIX,
  buildBrowserEntries,
  readBrowserSiblings,
} from "./controller-loaders/browser-bundle-builder.js";

/**
 * The browser entries the running telo release ships (the archive's
 * `browserEntries`, `kernel/specs/builtin-vocabulary.md`), resolved for a
 * controller through `ctx.resolveBuiltinBrowserEntry`.
 *
 * An entry is found, in this order:
 *  1. through the provider a host registered — the files its distribution
 *     carries (the CLI package's `browser-entries/`, a single-file executable's
 *     embedded asset), so every install of one release serves identical bytes;
 *  2. built from the source of the npm package the specifier names, which a
 *     source checkout has, into `<cache root>/browser-src/` by the builder the
 *     module browser entries use.
 * A kernel embedded with neither refuses with the way out.
 *
 * A built entry is `<fileName>` and the `<fileName>.siblings.json` sidecar of
 * every browser build, flat in one directory.
 */

/** Where a host's distribution carries the built entry: the directory holding
 *  `fileName` and its sidecar, or `undefined` when it carries none. `cacheRoot` is
 *  the kernel's cache root, where a distribution that unpacks the entry writes it. */
export type BuiltinBrowserEntryProvider = (entry: {
  specifier: string;
  fileName: string;
  cacheRoot: string | undefined;
}) => Promise<string | undefined>;

let provider: BuiltinBrowserEntryProvider | undefined;

/** Registered by a host that ships the built entries beside itself. Process-wide
 *  like the esbuild provider: it describes the distribution, not an application. */
export function setBuiltinBrowserEntryProvider(next: BuiltinBrowserEntryProvider | undefined): void {
  provider = next;
}

/** The file an entry is built to: its specifier, with `@` dropped and `/` as `-`. */
export function builtinBrowserEntryFileName(specifier: string): string {
  return `${specifier.replace(/^@/, "").replace(/[^A-Za-z0-9.]+/g, "-")}.mjs`;
}

function entryOf(specifier: string, asked: string): BuiltinBrowserEntry {
  const shipped = builtinBrowserEntries();
  const entry = shipped.find((candidate) => candidate.specifier === specifier);
  if (entry) return entry;
  throw new RuntimeError(
    "ERR_BROWSER_ENTRY_UNKNOWN",
    `${asked}: this telo release ships no browser entry '${specifier}'. ` +
      (shipped.length > 0
        ? `It ships ${shipped.map((candidate) => `'${candidate.specifier}'`).join(", ")} (\`telo builtins\` lists them).`
        : `It ships none.`),
  );
}

/** The package directory a specifier names, when its source is installed. */
function packageDirectoryOf(specifier: string): string | undefined {
  try {
    return path.dirname(createRequire(import.meta.url).resolve(`${specifier}/package.json`));
  } catch {
    return undefined;
  }
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

/** Build `entry` from its package's `src/index.ts` into the cache; the built directory. */
async function buildFromSource(
  entry: BuiltinBrowserEntry,
  cacheRoot: string,
  asked: string,
  log?: Logger,
): Promise<string | undefined> {
  const moduleDir = packageDirectoryOf(entry.specifier);
  const source = moduleDir === undefined ? undefined : path.join(moduleDir, "src", "index.ts");
  if (moduleDir === undefined || source === undefined || !(await isFile(source))) return undefined;
  try {
    const built = await buildBrowserEntries(
      {
        moduleDir,
        external: [],
        entries: [
          {
            specifier: entry.specifier,
            source,
            path: builtinBrowserEntryFileName(entry.specifier),
            exports: entry.exports,
          },
        ],
      },
      cacheRoot,
      log,
    );
    return built.directory;
  } catch (err) {
    if (err instanceof RuntimeError) throw new RuntimeError(err.code, `${asked}: ${err.message}`);
    throw err;
  }
}

/**
 * Resolve a browser entry the running telo release ships: the built file, the
 * files beside it and a digest over all of them, as `resolveBrowserEntry`
 * answers. An unknown specifier is `ERR_BROWSER_ENTRY_UNKNOWN` listing the ones
 * shipped; a kernel with no file for a shipped one is `ERR_BROWSER_ENTRY_UNAVAILABLE`.
 */
export async function resolveBuiltinBrowserEntryFiles(
  specifier: string,
  cacheRoot: string | undefined,
  asked: string,
  log?: Logger,
): Promise<BrowserEntryFiles> {
  const entry = entryOf(specifier, asked);
  const fileName = builtinBrowserEntryFileName(specifier);
  let directory = provider ? await provider({ specifier, fileName, cacheRoot }) : undefined;
  if (directory === undefined && cacheRoot !== undefined) {
    directory = await buildFromSource(entry, cacheRoot, asked, log);
  }
  if (directory === undefined) {
    throw new RuntimeError(
      "ERR_BROWSER_ENTRY_UNAVAILABLE",
      `${asked}: this kernel carries no built file for the browser entry '${specifier}'. The telo ` +
        `distributions (the CLI package, its single-file executable and images) carry it; a kernel ` +
        `embedded on its own has to register one with \`setBuiltinBrowserEntryProvider\`, or run ` +
        `from a checkout whose '${specifier}' sources are installed and with a cache directory to ` +
        `build into.`,
    );
  }
  return browserEntryFilesIn(
    directory,
    fileName,
    { specifier, abi: entry.abi, external: [], exports: [...entry.exports] },
    asked,
  );
}

/**
 * Build every shipped entry from source and write it into `destination`
 * (`<fileName>` and its sidecar each) — what a distribution carries. Throws when
 * an entry cannot be built from the installed sources.
 */
export async function placeBuiltinBrowserEntries(destination: string, cacheRoot: string): Promise<string[]> {
  await fs.mkdir(destination, { recursive: true });
  const placed: string[] = [];
  for (const entry of builtinBrowserEntries()) {
    const built = await buildFromSource(entry, cacheRoot, `placing '${entry.specifier}'`);
    if (built === undefined) {
      throw new RuntimeError(
        "ERR_BROWSER_ENTRY_UNAVAILABLE",
        `Cannot place browser entry '${entry.specifier}': its package sources are not installed here.`,
      );
    }
    const fileName = builtinBrowserEntryFileName(entry.specifier);
    for (const name of [fileName, `${fileName}${BROWSER_SIBLINGS_SUFFIX}`]) {
      await fs.copyFile(path.join(built, name), path.join(destination, name));
    }
    const siblings = await readBrowserSiblings(built, fileName);
    if (siblings.length > 0) {
      throw new RuntimeError(
        "ERR_BROWSER_BUILD_FAILED",
        `Browser entry '${entry.specifier}' builds with files beside it (${siblings.join(", ")}); ` +
          `a distribution carries one file per entry.`,
      );
    }
    placed.push(fileName);
  }
  return placed;
}

/**
 * What is wrong with the entries placed in `directory`, against what the
 * running engine builds from source: a file that differs from a fresh build, one
 * missing. Empty when the directory is what this release ships. That the entry
 * holds no Node built-in is the build's: it targets a browser with no external
 * set, so an import of one fails the build rather than reaching a file.
 */
export async function checkPlacedBuiltinBrowserEntries(directory: string, cacheRoot: string): Promise<string[]> {
  const problems: string[] = [];
  for (const entry of builtinBrowserEntries()) {
    const fileName = builtinBrowserEntryFileName(entry.specifier);
    const built = await buildFromSource(entry, cacheRoot, `checking '${entry.specifier}'`);
    if (built === undefined) {
      problems.push(`'${entry.specifier}' cannot be built from the installed sources to compare against.`);
      continue;
    }
    for (const name of [fileName, `${fileName}${BROWSER_SIBLINGS_SUFFIX}`]) {
      const [placed, fresh] = await Promise.all([
        fs.readFile(path.join(directory, name)).catch(() => undefined),
        fs.readFile(path.join(built, name)),
      ]);
      if (placed === undefined) problems.push(`${name} is missing from ${directory}.`);
      else if (!placed.equals(fresh)) problems.push(`${name} is not what the built engine gives for '${entry.specifier}'.`);
    }
  }
  return problems;
}
