import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";

/**
 * How an entry enters the shared `.telo/cache`, which several processes — a
 * kernel, its child applications, its checkers — fill at once with no lock
 * between them (`kernel/specs/runtime-seam.md`, "The shared cache"). Two classes:
 *
 * - a **content entry**, named by a digest of what it was built from, is built
 *   whole under a name of this process's own beside its final name and renamed
 *   into place; when another process published it first, that copy is kept and
 *   this one discarded;
 * - an **index entry** names what a moving name reached, one file per name,
 *   replaced whole by rename, the last writer winning.
 *
 * A temporary left by a process that ended mid-write is never read.
 */
export const temporaryName = (target: string) => `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

/** Whether a failed rename found the entry already published by another process. */
function publishedMeanwhile(err: unknown, target: string): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return (code === "EEXIST" || code === "EPERM" || code === "EACCES" || code === "ENOTEMPTY") && fs.existsSync(target);
}

/** Publishes a content file. */
export async function publishCacheFile(target: string, content: string | Uint8Array): Promise<void> {
  const partial = temporaryName(target);
  try {
    await fsp.writeFile(partial, content);
    await fsp.rename(partial, target);
  } catch (err) {
    await fsp.rm(partial, { force: true });
    if (!publishedMeanwhile(err, target)) throw err;
  }
}

export function publishCacheFileSync(target: string, content: string | Uint8Array): void {
  const partial = temporaryName(target);
  try {
    fs.writeFileSync(partial, content);
    fs.renameSync(partial, target);
  } catch (err) {
    fs.rmSync(partial, { force: true });
    if (!publishedMeanwhile(err, target)) throw err;
  }
}

/** Moves `partial`, a file this process built under a name of its own, to
 *  `target` by the same rule. */
export async function publishCacheMove(partial: string, target: string): Promise<void> {
  try {
    await fsp.rename(partial, target);
  } catch (err) {
    await fsp.rm(partial, { force: true });
    if (!publishedMeanwhile(err, target)) throw err;
  }
}

/** Copies `source` into the cache at `target` by the same rule. */
export async function publishCacheCopy(source: string, target: string): Promise<void> {
  const partial = temporaryName(target);
  try {
    await fsp.copyFile(source, partial);
    await fsp.rename(partial, target);
  } catch (err) {
    await fsp.rm(partial, { force: true });
    if (!publishedMeanwhile(err, target)) throw err;
  }
}

/**
 * Publishes a content directory: `build` fills a directory of this process's
 * own, which is then renamed to `target`. A directory already at `target` is
 * kept and this copy discarded. Answers whether this call's copy is the one
 * that stands. A failing `build` publishes nothing.
 */
export async function publishCacheDirectory(
  target: string,
  build: (partial: string) => Promise<void>,
): Promise<boolean> {
  const partial = temporaryName(target);
  try {
    await fsp.mkdir(partial, { recursive: true });
    await build(partial);
  } catch (err) {
    await fsp.rm(partial, { recursive: true, force: true });
    throw err;
  }
  try {
    await fsp.rename(partial, target);
    return true;
  } catch (err) {
    await fsp.rm(partial, { recursive: true, force: true });
    if (publishedMeanwhile(err, target)) return false;
    throw err;
  }
}

/** Replaces an index entry whole, the last writer winning. */
export async function replaceIndexFile(target: string, content: string): Promise<void> {
  const partial = temporaryName(target);
  try {
    await fsp.writeFile(partial, content);
    await replaceFile(partial, target, content);
  } finally {
    await fsp.rm(partial, { force: true });
  }
}

/**
 * Replaces a cache file whole from code that cannot wait. An entry another
 * process holds is left as it is: on Windows a rename over a file being read or
 * replaced is refused (see {@link replaceFile}).
 */
export function replaceCacheFileSync(target: string, content: string | Uint8Array): void {
  const partial = temporaryName(target);
  try {
    fs.writeFileSync(partial, content);
    try {
      fs.renameSync(partial, target);
    } catch (err) {
      if (!isReplaceContention(err) || !fs.existsSync(target)) throw err;
    }
  } finally {
    fs.rmSync(partial, { force: true });
  }
}

/**
 * Renames `partial`, a file holding `content`, over `target`. On Windows that
 * fails with `EPERM` / `EACCES` / `EBUSY` while another process replaces or
 * reads `target` — parallel kernels sharing one cache hit it on a cold start —
 * so it is tried again until that process lets go. The other writer having
 * landed the very same content is the outcome wanted.
 */
export async function replaceFile(partial: string, target: string, content: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await fsp.rename(partial, target);
      return;
    } catch (err) {
      if (!isReplaceContention(err) || attempt >= REPLACE_ATTEMPTS) throw err;
      if (await holdsContent(target, content)) return;
      // Real time: waits out another process's hold on the file.
      await new Promise((resolve) => setTimeout(resolve, REPLACE_BACKOFF_MS * attempt));
    }
  }
}

function isReplaceContention(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
}

export async function holdsContent(file: string, content: string): Promise<boolean> {
  try {
    return (await fsp.readFile(file, "utf8")) === content;
  } catch {
    // Absent or unreadable — not holding it.
    return false;
  }
}

const REPLACE_ATTEMPTS = 10;
const REPLACE_BACKOFF_MS = 20;
