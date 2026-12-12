import type { Logger } from "@telorun/sdk";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { replaceIndexFile, temporaryName } from "../cache-entries.js";

/**
 * How a build family reclaims what nothing uses (`kernel/specs/runtime-seam.md`
 * §9). A family is a directory of content entries that may also hold index
 * entries, `<id>.index.json`, each naming a content entry by its `key`. The
 * families are `controller-src/` and `browser-src/` (a build per entry file),
 * `cargo/<backend>/libraries/` (a native library per crate, `napi-loader.ts`) and
 * `linked/` (no index entries, `linked-entries.ts`). Each content entry carries a
 * use mark, its modification time — metadata, never content:
 *
 * - a writer about to replace an index entry first marks the entry it supersedes
 *   as used now, then replaces the index;
 * - every process using an entry marks it when it takes it and renews the mark
 *   once an hour while it runs;
 * - after any publication into a family — an index replaced, a content entry
 *   placed — the writer reclaims, by renaming it to a temporary name and then
 *   removing it, every entry that is not an index entry, that no index entry
 *   names and whose mark is older than a day. A temporary a crashed writer left
 *   is caught by the same rule; one still being written has a fresh mark.
 *
 * So a process that read an index before it was replaced finds the entry it read
 * for a day, and one still running keeps it as long as it runs. A failed mark or
 * reclaim is a warning, never a failed build. A cache this process cannot write is
 * never marked or reclaimed.
 */

const RECLAIM_AFTER_MS = 24 * 60 * 60 * 1000;
const RENEW_EVERY_MS = 60 * 60 * 1000;

const INDEX_SUFFIX = ".index.json";

const writableFamilies = new Map<string, Promise<boolean>>();

/** Whether this process can write the family's directory; settled once per family
 *  that exists. */
function familyWritable(familyDir: string): Promise<boolean> {
  let known = writableFamilies.get(familyDir);
  if (!known) {
    known = fs.access(familyDir, fs.constants.W_OK).then(
      () => true,
      (err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") writableFamilies.delete(familyDir);
        return false;
      },
    );
    writableFamilies.set(familyDir, known);
  }
  return known;
}

type MarkOutcome = "marked" | "absent" | "failed";

// Real time throughout: marks are judged against file mtimes, the filesystem's clock.
async function markUsed(dir: string, log: Pick<Logger, "warn"> | undefined): Promise<MarkOutcome> {
  const now = new Date();
  try {
    await fs.utimes(dir, now, now);
    return "marked";
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    log?.warn("could not mark a cached build as used", { "telo.cache.dir": dir }, { error: err });
    return "failed";
  }
}

/** Where a renewal warns once the kernel that took the build is gone. */
const processWarnings: Pick<Logger, "warn"> = {
  warn(message, attributes, options) {
    const dir = attributes?.["telo.cache.dir"];
    const error = options?.error instanceof Error ? `: ${options.error.message}` : "";
    process.emitWarning(`${message} (${String(dir)})${error}`, { code: "TELO_CACHE_BUILD_HOLD" });
  },
};

// The logger is held weakly: a hold lasts as long as the process, the kernel that took it may not.
const held = new Map<string, WeakRef<Logger> | undefined>();
let renewal: ReturnType<typeof setInterval> | undefined;

async function renewHeld(): Promise<void> {
  for (const [dir, holder] of held) {
    // A holder whose kernel is gone warns the process instead.
    const log = holder?.deref() ?? processWarnings;
    if ((await markUsed(dir, log)) === "absent") {
      held.delete(dir);
      log.warn("a cached build this process holds was removed", { "telo.cache.dir": dir });
    }
  }
}

/**
 * Take `dir`, a content entry of a family, for as long as this process runs: its
 * mark is set now and renewed every hour. Answers `false` when the entry is no
 * longer there, which the caller treats as a miss.
 */
export async function holdBuild(dir: string, log?: Logger): Promise<boolean> {
  if (!(await familyWritable(path.dirname(dir)))) {
    try {
      await fs.access(dir);
      return true;
    } catch {
      return false;
    }
  }
  if ((await markUsed(dir, log)) === "absent") return false;
  held.set(dir, log && new WeakRef(log));
  if (!renewal) {
    renewal = setInterval(() => void renewHeld(), RENEW_EVERY_MS);
    renewal.unref();
  }
  return true;
}

/**
 * Replace the index entry `indexFile` of the family in `familyDir` with
 * `content`, after marking the entry it supersedes, then reclaim the family.
 */
export async function replaceBuildIndex(options: {
  readonly familyDir: string;
  readonly indexFile: string;
  readonly content: string;
  /** The key the index named until now, when it named another. */
  readonly superseded?: string;
  readonly log?: Logger;
}): Promise<void> {
  const { familyDir, indexFile, content, superseded, log } = options;
  const writable = await familyWritable(familyDir);
  if (writable && superseded !== undefined) await markUsed(path.join(familyDir, superseded), log);
  await replaceIndexFile(indexFile, content);
  if (writable) await reclaimFamily(familyDir, log);
}

/** Reclaim the family in `familyDir` after this process placed a content entry in it. */
export async function reclaimAfterPlacing(familyDir: string, log?: Logger): Promise<void> {
  if (await familyWritable(familyDir)) await reclaimFamily(familyDir, log);
}

/** The key an index entry names; `undefined` for one absent or unparseable. */
export async function namedKey(file: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  try {
    const key = (JSON.parse(text) as { key?: unknown }).key;
    return typeof key === "string" ? key : undefined;
  } catch {
    return undefined;
  }
}

async function reclaimFamily(familyDir: string, log: Logger | undefined): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(familyDir);
  } catch (err) {
    log?.warn("could not list a build cache to reclaim it", { "telo.cache.dir": familyDir }, { error: err });
    return;
  }
  let named: Set<string>;
  try {
    const keys = await Promise.all(
      names.filter((name) => name.endsWith(INDEX_SUFFIX)).map((name) => namedKey(path.join(familyDir, name))),
    );
    named = new Set(keys.filter((key): key is string => key !== undefined));
  } catch (err) {
    // An index that cannot be read says nothing about what is named: reclaim nothing.
    log?.warn("could not read a build index to reclaim the cache", { "telo.cache.dir": familyDir }, { error: err });
    return;
  }
  const cutoff = Date.now() - RECLAIM_AFTER_MS;
  for (const name of names) {
    if (name.endsWith(INDEX_SUFFIX) || named.has(name)) continue;
    const entry = path.join(familyDir, name);
    try {
      if ((await fs.lstat(entry)).mtimeMs > cutoff) continue;
      const doomed = temporaryName(entry);
      await fs.rename(entry, doomed);
      await fs.rm(doomed, { recursive: true, force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      log?.warn("could not reclaim a superseded build", { "telo.cache.dir": entry }, { error: err });
    }
  }
}
