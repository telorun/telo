import { setBuiltinBrowserEntryProvider, type BuiltinBrowserEntryProvider } from "@telorun/kernel";
import { RuntimeError } from "@telorun/sdk";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { appsRoot } from "../package/app-home.js";
import { nodeDirectory } from "../standalone/node-directory.js";

/**
 * Where this distribution carries the browser entries the telo release ships
 * (`ctx.resolveBuiltinBrowserEntry`), registered with the kernel once:
 *
 *  - the single-file executable carries each entry as an embedded asset, unpacked
 *    on first use to `<cache root>/browser-entries/<content digest>/` — the
 *    kernel's cache root, or the packaged-app directory when the kernel has none —
 *    the same files whichever machine unpacked them;
 *  - an installed package or image carries `browser-entries/` beside `dist/`,
 *    placed by `scripts/place-browser-entries.mjs`;
 *  - a source checkout has neither, and the kernel builds the entry from source.
 */

/** The key the standalone build embeds an entry's built file under. */
export const BROWSER_ENTRY_ASSET_PREFIX = "browser-entry:";

const SIDECAR_SUFFIX = ".siblings.json";
/** What the sidecar of an entry built with nothing beside it holds. */
const NO_SIBLINGS = `${JSON.stringify({ files: [] })}\n`;

export interface SeaModule {
  isSea(): boolean;
  getRawAsset(key: string): ArrayBuffer;
}

function seaModule(): SeaModule | undefined {
  try {
    const sea = createRequire(import.meta.url)("node:sea") as SeaModule;
    return sea.isSea() ? sea : undefined;
  } catch {
    return undefined;
  }
}

function embedded(sea: SeaModule, fileName: string): Buffer | undefined {
  try {
    return Buffer.from(sea.getRawAsset(`${BROWSER_ENTRY_ASSET_PREFIX}${fileName}`));
  } catch {
    return undefined;
  }
}

function unavailable(directory: string, cause: unknown): RuntimeError {
  const reason = cause instanceof Error ? cause.message : String(cause);
  const error = new RuntimeError(
    "ERR_BROWSER_ENTRY_UNAVAILABLE",
    `Cannot unpack the browser entry into ${directory}: ${reason}. The cache root must be writable.`,
  );
  error.cause = cause;
  return error;
}

/** Write `bytes` and its empty sidecar under `root`, keyed by their digest; the directory. */
function unpack(fileName: string, bytes: Buffer, root: string): string {
  const directory = path.join(root, "browser-entries", createHash("sha256").update(bytes).digest("hex").slice(0, 32));
  const sidecar = path.join(directory, `${fileName}${SIDECAR_SUFFIX}`);
  if (fs.existsSync(sidecar)) return directory;
  const staging = `${directory}.${process.pid}.tmp`;
  try {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, fileName), bytes);
    // Last, so a reader finding the sidecar finds the entry.
    fs.writeFileSync(path.join(staging, `${fileName}${SIDECAR_SUFFIX}`), NO_SIBLINGS);
    fs.rmSync(directory, { recursive: true, force: true });
    fs.renameSync(staging, directory);
    return directory;
  } catch (cause) {
    fs.rmSync(staging, { recursive: true, force: true });
    if (fs.existsSync(sidecar)) return directory;
    throw unavailable(directory, cause);
  }
}

/** The package's own directory — `dist/browser-entries/` is two levels below it — or the
 *  `-node` archive's, which holds `browser-entries/` beside its bundle. */
function packageDirectory(): string {
  return nodeDirectory() ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

/** The provider a distribution registers: the embedded entries of `sea` when it is
 *  a single-file executable, else the `browser-entries/` beside the package. */
export function builtinBrowserEntryProviderFor(sea: SeaModule | undefined): BuiltinBrowserEntryProvider {
  return async ({ fileName, cacheRoot }) => {
    if (sea) {
      const bytes = embedded(sea, fileName);
      if (bytes === undefined) return undefined;
      const root = cacheRoot ?? appsRoot();
      if (root === null) {
        throw new RuntimeError(
          "ERR_BROWSER_ENTRY_UNAVAILABLE",
          `Cannot unpack the browser entry '${fileName}': no cache root and no writable directory. Set TELO_APP_DIR to a writable directory.`,
        );
      }
      return unpack(fileName, bytes, root);
    }
    const directory = path.join(packageDirectory(), "browser-entries");
    return fs.existsSync(path.join(directory, fileName)) ? directory : undefined;
  };
}

export function installBuiltinBrowserEntryProvider(): void {
  setBuiltinBrowserEntryProvider(builtinBrowserEntryProviderFor(seaModule()));
}
