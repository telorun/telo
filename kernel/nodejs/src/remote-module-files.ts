import { httpManifestUrl } from "@telorun/analyzer";
import { RuntimeError, fetchOrThrow } from "@telorun/sdk";
import { createHash } from "crypto";
import { createWriteStream, statSync } from "fs";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";
import { pathToFileURL } from "url";

import { publishCacheMove, temporaryName } from "./cache-entries.js";
import { moduleHomeForCanonical } from "./manifest-sources/local-manifest-cache-source.js";
import {
  moduleFileIndexName,
  readOriginDigest,
  writeOriginDigests,
} from "./manifest-sources/origin-digests.js";
import { assertPublicEgress } from "./transports/egress-guard.js";

/** The largest file fetched from a plain URL, and how long one fetch may take. */
export const MAX_REMOTE_FILE_BYTES = 512 * 1024 * 1024;
export const REMOTE_FILE_TIMEOUT_MS = 5 * 60_000;

/** The directory under a module's home holding its fetched files. */
export const MODULE_FILES_DIRECTORY = ".files";

/** A module read from a plain `http(s)://` URL: where its manifest lives and
 *  where its files are kept. */
export interface RemoteModule {
  /** The URL of the module's `telo.yaml`; files are located beside it. */
  readonly manifestUrl: string;
  /** `sha256:<hex>` of the manifest's bytes — the version of the module a file
   *  belongs to. */
  readonly manifestDigest: string;
  /** The module's home: each file is a content entry
   *  `<home>/.files/sha256-<hex of its bytes>/<relative path>`. */
  readonly home: string;
  /** The manifest cache directory whose index names each file's entry. */
  readonly indexRoot: string;
  /** A directory that must be owned by this user and closed to others before
   *  anything is written beneath it — a scratch directory in a shared temp. */
  readonly privateRoot?: string;
}

/** The manifest URL a module requested as `ref` is read from, or `undefined`
 *  when `ref` is not an http(s) URL. */
export const remoteManifestUrl = httpManifestUrl;

/** Where a module with no cache root to live in keeps its files, laid out as a
 *  manifest cache directory: `root` holds the index, `directory` is the
 *  module's home beneath it, placed as the cache places it. Private to this
 *  user. */
export function remoteModuleScratchDirectory(manifestUrl: string): { directory: string; root: string } {
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "user";
  const root = path.join(os.tmpdir(), `telo-remote-modules-${uid}`);
  const directory = moduleHomeForCanonical(manifestUrl, "", root);
  if (directory === null) {
    throw new RuntimeError(
      "ERR_MODULE_FILES_UNAVAILABLE",
      `Cannot keep the files of '${manifestUrl}': the manifest cache has no place for it.`,
    );
  }
  return { root, directory };
}

async function ensurePrivateDirectory(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(dir);
  const owner = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (!stat.isDirectory() || (owner !== undefined && (stat.uid !== owner || (stat.mode & 0o077) !== 0))) {
    throw new RuntimeError(
      "ERR_MODULE_FILES_UNAVAILABLE",
      `Refusing to keep module files in '${dir}': it must be a directory owned by this user that ` +
        `no one else can use. Remove it, or set TELO_CACHE_DIR to a directory of your own.`,
    );
  }
}

/** The content entry of a file whose bytes hash to `digest`. */
const entryPath = (filesRoot: string, digest: string, relative: string) =>
  path.join(filesRoot, digest.replace(":", "-"), relative);

const isFile = (file: string): boolean => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/**
 * The module files of modules read over plain HTTP: a module file is fetched
 * from beside its manifest URL on first use and kept on disk, so a claim on it
 * (`!module-path`, `!include-*`, `ctx.resolveModuleFile`) resolves to a local
 * file exactly as it does for a module with a payload artifact.
 *
 * Each file is a content entry named by the digest of its bytes, reached through
 * the index entry `sha256:<manifest hex> <file URL>`: every later load of the
 * same manifest — pinned or not — reuses it, a changed manifest fetches anew,
 * and a process keeps the entry it resolved.
 *
 * A plain URL cannot be listed, so a claim names a file — never a directory —
 * and nothing verifies what the origin sends beyond the manifest's own pin.
 */
export class RemoteModuleFiles {
  private readonly modules = new Map<string, RemoteModule>();
  private readonly fetched = new Map<string, Promise<string>>();

  clear(): void {
    this.modules.clear();
    this.fetched.clear();
  }

  register(source: string, module: RemoteModule): void {
    this.modules.set(source, module);
  }

  has(source: string): boolean {
    return this.modules.has(source);
  }

  /** The `file://` URI of `relative` (module-root-relative, already confined) in
   *  the module whose manifest was read as `source`. */
  async resolve(source: string, relative: string): Promise<string> {
    const module = this.modules.get(source);
    if (!module) {
      throw new RuntimeError(
        "ERR_MODULE_FILES_UNAVAILABLE",
        `Cannot resolve '${relative}': '${source}' is not a module read over HTTP.`,
      );
    }
    const leaves = () =>
      new RuntimeError(
        "ERR_MODULE_FILES_UNAVAILABLE",
        `Cannot resolve '${relative}' against module '${module.manifestUrl}': the path leaves the module.`,
      );
    const home = path.resolve(module.home);
    if (!path.join(home, relative).startsWith(home + path.sep)) throw leaves();
    // The URL is what is fetched: `%2e%2e` and a backslash are read by it as
    // parts of the path, which the local path above does not see.
    const url = new URL(relative, module.manifestUrl);
    if (!url.href.startsWith(new URL("./", module.manifestUrl).href)) throw leaves();

    const name = moduleFileIndexName(module.manifestDigest, url.href);
    let pending = this.fetched.get(name);
    if (!pending) {
      pending = this.materialize(module, home, relative, url.href, name, leaves);
      this.fetched.set(name, pending);
      pending.catch(() => this.fetched.delete(name));
    }
    return pathToFileURL(await pending).href;
  }

  private async materialize(
    module: RemoteModule,
    home: string,
    relative: string,
    url: string,
    name: string,
    leaves: () => RuntimeError,
  ): Promise<string> {
    if (module.privateRoot) await ensurePrivateDirectory(module.privateRoot);
    const filesRoot = path.join(home, MODULE_FILES_DIRECTORY);
    const recorded = readOriginDigest(module.indexRoot, name);
    if (recorded !== undefined && isFile(entryPath(filesRoot, recorded, relative))) {
      return entryPath(filesRoot, recorded, relative);
    }

    await assertPublicEgress(url);
    // Real time: a bound on a fetch, judged against the origin's clock.
    const response = await fetchOrThrow(
      url,
      { signal: AbortSignal.timeout(REMOTE_FILE_TIMEOUT_MS) },
      { operation: "Module file read" },
    );
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new RuntimeError(
        "ERR_MODULE_FILES_UNAVAILABLE",
        `Cannot resolve '${relative}' against module '${module.manifestUrl}': ${url} returned ` +
          `${response.status} ${response.statusText}. A module read over HTTP serves its files ` +
          `from beside its telo.yaml, and a claim names a file, never a directory.`,
      );
    }

    await fs.mkdir(filesRoot, { recursive: true });
    const partial = temporaryName(path.join(filesRoot, "download"));
    const hash = createHash("sha256");
    let received = 0;
    const cap = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        if (received > MAX_REMOTE_FILE_BYTES) {
          done(
            new RuntimeError(
              "ERR_MODULE_FILES_UNAVAILABLE",
              `Cannot resolve '${relative}' against module '${module.manifestUrl}': ${url} is larger ` +
                `than the ${MAX_REMOTE_FILE_BYTES} bytes a module file fetched over HTTP may be.`,
            ),
          );
          return;
        }
        hash.update(chunk);
        done(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        cap,
        createWriteStream(partial, { flags: "wx" }),
      );
      const digest = `sha256:${hash.digest("hex")}`;
      const entry = path.join(filesRoot, digest.replace(":", "-"));
      const target = path.join(entry, relative);
      await fs.mkdir(path.dirname(target), { recursive: true });
      // A link inside the entry must not carry the write out of it.
      const root = await fs.realpath(entry);
      const parent = await fs.realpath(path.dirname(target));
      if (parent !== root && !parent.startsWith(root + path.sep)) throw leaves();
      await publishCacheMove(partial, target);
      await writeOriginDigests(module.indexRoot, new Map([[name, digest]]));
      return target;
    } finally {
      await fs.rm(partial, { force: true });
    }
  }
}
