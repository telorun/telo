/**
 * Fetching, extracting and writing the files a module's `sources:` block stages.
 *
 * One implementation for both callers: `telo release stage` stages every entry
 * of a module, and a kernel reading a source checkout stages the one entry a
 * resolution needs, on first use — the way it builds a controller from source.
 * Either way a file is written only once its bytes and execute bit match the
 * pin, so what lands on disk is what the manifest says it is.
 */

import {
  resolveSourceUrl,
  sourceUrlProblem,
  type ModuleSource,
  type SourceArchiveFormat,
  type SourceEntry,
} from "@telorun/analyzer";
import { NOOP_LOGGER, type Logger } from "@telorun/sdk";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { egressDenialOf, transportFetch } from "../transports/egress-guard.js";
import { processSourceMirror, type SourceMirror } from "./source-mirror.js";
import { computeDirectoryDigest, type PayloadFile } from "./files-integrity.js";
import { describeLayerViolations, findLayerViolations } from "./layer-entry-rules.js";
import { DIRECTORY_SCOPE, replaceDirectory } from "./staged-directory.js";
import { checkStagedEntry, type StagedEntryState } from "./staged-entry.js";
import { isBundleEntry, readTarGzEntries, type ArchiveEntry } from "./tar.js";

/** Reads the archive at a URL, in the format its source declares, into its entries. */
export interface ArchiveReader {
  (url: string, format: SourceArchiveFormat): Promise<ArchiveEntry[]>;
  /** The mirror the archives are asked of, when they are not asked of their URL. */
  readonly sourceMirror?: () => SourceMirror | undefined;
}

/** How a refusal of an archive's content names the mirror that served it. */
function servedBy(mirror: SourceMirror | undefined): string {
  return mirror ? ` (served by the source mirror ${mirror.base})` : "";
}

/** The archive could not be obtained: the network, the upstream, or the egress
 *  policy refused it. Distinct from an archive that was obtained and does not
 *  hold what the pin says, which is never a question of the environment. */
export class ArchiveFetchError extends Error {}

/** The archive was obtained and does not hold the file its entry declares: the
 *  member is absent or ambiguous, the archive does not read, or the bytes or
 *  execute bit differ from the pin. Any other staging failure — a write that
 *  failed — is neither this nor a fetch error. */
export class ArchiveContentError extends Error {}

/** A staging failure as the clause after "the file is staged by source 'x'",
 *  saying which kind it was, so a failed write is never read as a bad pin. */
export function describeStagingFailure(err: unknown, what: "file" | "directory" = "file"): string {
  const detail = err instanceof Error ? err.message : String(err);
  if (err instanceof ArchiveFetchError) return `and its archive could not be fetched: ${detail}`;
  if (err instanceof ArchiveContentError) return `but its archive does not hold the pinned ${what}: ${detail}`;
  return `and staging it failed: ${detail}`;
}

const FETCH_TIMEOUT_MS = 5 * 60_000;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_REDIRECTS = 10;

const RETRY_DELAYS_MS = [1_000, 3_000];

function fetchFailure(url: string, err: unknown, timeoutMs: number): ArchiveFetchError {
  if ((err as { name?: unknown }).name === "TimeoutError") {
    return new ArchiveFetchError(
      `could not fetch the archive ${url}: no complete response within ${timeoutMs / 1000}s`,
    );
  }
  const cause = (err as { cause?: unknown }).cause;
  const detail = cause instanceof Error ? cause.message : err instanceof Error ? err.message : String(err);
  return new TransientFetchFailure(`could not fetch the archive ${url}: ${detail}`);
}

/**
 * One fetch per URL while the reader holds the archive; the caller decides its
 * life. A request is bounded in time, in response size and in decompressed size,
 * may not end at a URL a source could not name, and is sent under the kernel's egress
 * policy (`TELO_EGRESS`) at every hop; with a source mirror it goes to the mirror
 * alone and no hop may leave it. A transient failure is retried
 * ({@link fetchArchive}); a failed read is never cached, so the next lookup
 * tries again. With `idleReleaseMs` a decoded archive nobody has looked up for
 * that long is dropped, on an unref'd timer that never keeps the process alive.
 */
export function createArchiveReader(
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    maxBytes?: number;
    maxExtractedBytes?: number;
    idleReleaseMs?: number;
    /** Waits before the second and third attempt. */
    retryDelaysMs?: readonly number[];
    /** The process's `TELO_SOURCE_MIRROR` unless given. */
    sourceMirror?: () => SourceMirror | undefined;
  } = {},
): ArchiveReader {
  const fetchImpl = options.fetchImpl ?? transportFetch;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_ARCHIVE_BYTES;
  const maxExtractedBytes = options.maxExtractedBytes ?? MAX_EXTRACTED_BYTES;
  const retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const sourceMirror = options.sourceMirror ?? processSourceMirror;
  type Held = { entries: Promise<ArchiveEntry[]>; resolved: boolean; timer?: NodeJS.Timeout };
  const cache = new Map<string, Held>();
  // The idle clock runs only once the archive is decoded, never during a fetch. Real time:
  // it frees the host's memory, not application time.
  const arm = (key: string, held: Held): void => {
    const idleReleaseMs = options.idleReleaseMs;
    if (idleReleaseMs === undefined || !held.resolved) return;
    clearTimeout(held.timer);
    held.timer = setTimeout(() => {
      if (cache.get(key) === held) cache.delete(key);
    }, idleReleaseMs);
    held.timer.unref();
  };
  const reader: ArchiveReader = (url, format) => {
    const key = `${format}\0${url}`;
    let held = cache.get(key);
    if (!held) {
      const entries = (async () => {
        const mirror = sourceMirror();
        const bytes = await fetchArchive(url, mirror, fetchImpl, timeoutMs, maxBytes, retryDelaysMs);
        try {
          return await readTarGzEntries(bytes, { maxBytes: maxExtractedBytes });
        } catch (err) {
          throw new ArchiveContentError(
            `the archive ${url} does not read as ${format}: ` +
              `${err instanceof Error ? err.message : String(err)}${servedBy(mirror)}`,
          );
        }
      })();
      const created: Held = { entries, resolved: false };
      held = created;
      cache.set(key, created);
      entries.then(
        () => {
          created.resolved = true;
          if (cache.get(key) === created) arm(key, created);
        },
        () => {
          if (cache.get(key) === created) cache.delete(key);
        },
      );
    }
    arm(key, held);
    return held.entries;
  };
  return Object.assign(reader, { sourceMirror });
}

/**
 * The bytes at `url`, fetched as a `sources:` archive is: through the source
 * mirror when one is set and from `url` itself only when none is, under the
 * egress policy, bounded in time and size and retried on a transient failure.
 * Verifying them is the caller's. Throws {@link ArchiveFetchError}.
 */
export async function fetchSourceBytes(
  url: string,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    maxBytes?: number;
    retryDelaysMs?: readonly number[];
    /** The process's `TELO_SOURCE_MIRROR` unless given. */
    sourceMirror?: () => SourceMirror | undefined;
  } = {},
): Promise<Buffer> {
  const refusal = sourceUrlProblem(url);
  if (refusal) throw new ArchiveFetchError(refusal.detail);
  return fetchArchive(
    url,
    (options.sourceMirror ?? processSourceMirror)(),
    options.fetchImpl ?? transportFetch,
    options.timeoutMs ?? FETCH_TIMEOUT_MS,
    options.maxBytes ?? MAX_ARCHIVE_BYTES,
    options.retryDelaysMs ?? RETRY_DELAYS_MS,
  );
}

/** Whether a failed attempt is worth another: a network error, a 5xx or a 429. */
class TransientFetchFailure extends ArchiveFetchError {}

async function fetchArchive(
  url: string,
  mirror: SourceMirror | undefined,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxBytes: number,
  retryDelaysMs: readonly number[],
): Promise<Buffer> {
  const attempts = retryDelaysMs.length + 1;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchArchiveOnce(url, mirror, fetchImpl, timeoutMs, maxBytes);
    } catch (err) {
      if (!(err instanceof TransientFetchFailure)) throw err;
      if (attempt === attempts) {
        throw new ArchiveFetchError(`${err.message} (${attempts} attempts)`, { cause: err });
      }
      // Real time: a backoff against the archive's origin, judged by its clock.
      await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt - 1]));
    }
  }
}

async function fetchArchiveOnce(
  url: string,
  mirror: SourceMirror | undefined,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxBytes: number,
): Promise<Buffer> {
  const asked = mirror ? `${url} through the source mirror ${mirror.base}` : url;
  const tooLarge = () => new ArchiveFetchError(`the archive ${asked} is larger than the ${maxBytes}-byte limit`);
  // Real time: a bound on a fetch, judged against the origin's clock.
  const signal = AbortSignal.timeout(timeoutMs);
  // Redirects are followed here rather than by fetch, so each location is vetted
  // before any request goes to it: a redirect may not take the request somewhere
  // the manifest could not have named — a plain-http location above all.
  let response: Response;
  let current = mirror ? mirror.requestFor(url) : url;
  for (let hops = 0; ; hops++) {
    try {
      response = await fetchImpl(current, { signal, redirect: "manual" });
    } catch (err) {
      const denial = egressDenialOf(err);
      if (denial) {
        throw new ArchiveFetchError(`the archive request ${mirror ? asked : current} was refused: ${denial.message}`, {
          cause: denial,
        });
      }
      throw fetchFailure(asked, err, timeoutMs);
    }
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || location === null) break;
    await response.body?.cancel();
    if (hops === MAX_REDIRECTS) {
      throw new ArchiveFetchError(`the archive request ${asked} was redirected more than ${MAX_REDIRECTS} times`);
    }
    const next = new URL(location, current).href;
    if (mirror) {
      if (!mirror.holds(next)) {
        throw new ArchiveFetchError(`the archive request ${asked} was redirected to ${next}, away from the mirror`);
      }
      current = next;
      continue;
    }
    const refusal = sourceUrlProblem(next);
    if (refusal) {
      throw new ArchiveFetchError(`the archive request ${url} was redirected to ${next}: ${refusal.detail}`);
    }
    current = next;
  }
  if (!response.ok) {
    await response.body?.cancel();
    const message = `the archive request ${asked} answered ${response.status} ${response.statusText}`;
    throw response.status >= 500 || response.status === 429
      ? new TransientFetchFailure(message)
      : new ArchiveFetchError(message);
  }
  if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
    await response.body?.cancel();
    throw tooLarge();
  }
  const reader = response.body?.getReader();
  if (!reader) throw new ArchiveFetchError(`the archive request ${asked} answered with no body`);
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    let chunk: Awaited<ReturnType<typeof reader.read>>;
    try {
      chunk = await reader.read();
    } catch (err) {
      throw fetchFailure(asked, err, timeoutMs);
    }
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(Buffer.from(chunk.value));
  }
  return Buffer.concat(chunks);
}

const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const memberName = (name: string): string => name.replace(/^(\.\/)+/, "");

/** One file out of the archive a source names. */
export async function extractMember(
  archives: ArchiveReader,
  source: ModuleSource,
  url: string,
  member: string,
): Promise<{ content: Buffer; executable: boolean }> {
  const entries = await archives(url, source.archive);
  const matches = entries.filter(isBundleEntry).filter((entry) => memberName(entry.name) === memberName(member));
  if (matches.length > 1) {
    throw new ArchiveContentError(
      `member '${member}' occurs ${matches.length} times in the archive, so which file it names is ambiguous`,
    );
  }
  const found = matches[0];
  if (!found) throw new ArchiveContentError(`member '${member}' is not in the archive`);
  if ("link" in found) {
    throw new ArchiveContentError(`member '${member}' is a symbolic link in the archive, not a file`);
  }
  const content = typeof found.content === "string" ? Buffer.from(found.content) : Buffer.from(found.content);
  return { content, executable: found.executable === true };
}

/** The segments of an archive path, `.` and empty ones dropped. */
const segmentsOf = (name: string): string[] =>
  name.split("/").filter((segment) => segment !== "" && segment !== ".");

/** The path a segment list names once its `..` are applied, climbing out dropped. */
function resolvedSegments(segments: readonly string[]): string[] {
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === "..") out.pop();
    else out.push(segment);
  }
  return out;
}

const startsWithSegments = (segments: readonly string[], prefix: readonly string[]): boolean =>
  prefix.length <= segments.length && prefix.every((segment, index) => segments[index] === segment);

/**
 * One directory out of the archive a source names: every file and link beneath
 * `member` (`.` for the whole archive), by path relative to it, and the digest
 * its pin holds. A hard link is the file it names. Nothing of it may leave the
 * directory: a name or a link's target that does, a link leading to anything but
 * a file of the directory, and an entry that is no file or link refuse it whole.
 * Without `executeBits` no file of it is executable.
 */
export async function extractDirectory(
  archives: ArchiveReader,
  source: ModuleSource,
  url: string,
  member: string,
  { executeBits }: { executeBits: boolean },
): Promise<{ files: PayloadFile[]; sha256: string }> {
  const refuse = (reason: string) => new ArchiveContentError(`member '${member}' ${reason}`);
  const prefix = segmentsOf(member);
  if (prefix.includes("..")) throw refuse("points outside the archive");
  const entries = await archives(url, source.archive);

  /** What each path beneath the member is, `..` refused. */
  const inside: { name: string; entry: ArchiveEntry }[] = [];
  let present = prefix.length === 0;
  for (const entry of entries) {
    const segments = segmentsOf(entry.name);
    if (segments.includes("..")) {
      if (startsWithSegments(segments, prefix) || startsWithSegments(resolvedSegments(segments), prefix)) {
        throw refuse(`cannot be staged: the archive path '${entry.name}' leads through '..'`);
      }
      continue;
    }
    if (!startsWithSegments(segments, prefix)) continue;
    const isDirectory = "other" in entry && entry.other === "directory";
    if (segments.length === prefix.length) {
      if (!isDirectory && prefix.length > 0) {
        throw refuse(`is ${"link" in entry ? "a symbolic link" : "one file"} in the archive, not a directory`);
      }
      present = true;
      continue;
    }
    present = true;
    if (!isDirectory) inside.push({ name: segments.slice(prefix.length).join("/"), entry });
  }
  if (!present) throw refuse("is not in the archive");
  if (inside.length === 0) throw refuse("holds no file in the archive");

  const byName = new Map(inside.map(({ name, entry }) => [name, entry]));
  const files: PayloadFile[] = [];
  const problems: string[] = [];
  for (const { name, entry } of inside) {
    const target = "link" in entry ? entry.link : "";
    if (/[\\\0]/.test(name) || /[\\\0]/.test(target)) {
      problems.push(`  '${name}': holds a character no path of a module may`);
      continue;
    }
    if ("other" in entry) {
      problems.push(`  '${name}': is a ${entry.other}; only files and links can ship`);
      continue;
    }
    if ("link" in entry) {
      files.push({ name, link: entry.link });
      continue;
    }
    const file = "hardLink" in entry ? hardLinkedFile(entry, prefix, byName) : entry;
    if (!file) {
      problems.push(
        `  '${name}' → '${(entry as { hardLink: string }).hardLink}': is a hard link to nothing that is a file of the directory`,
      );
      continue;
    }
    const content = typeof file.content === "string" ? Buffer.from(file.content) : file.content;
    files.push(executeBits && file.executable ? { name, content, executable: true } : { name, content });
  }
  const violations = findLayerViolations(files, undefined, DIRECTORY_SCOPE);
  if (violations.length > 0) problems.push(describeLayerViolations(violations));
  if (problems.length > 0) {
    throw refuse(`cannot be staged, because an entry of it would not stay a file of the directory:\n${problems.join("\n")}`);
  }
  return { files, sha256: await computeDirectoryDigest(files, { executeBits }) };
}

type FileEntry = Extract<ArchiveEntry, { content: unknown }>;

/** The file a hard link names, through any chain of them, within the directory. */
function hardLinkedFile(
  start: Extract<ArchiveEntry, { hardLink: string }>,
  prefix: readonly string[],
  byName: ReadonlyMap<string, ArchiveEntry>,
): FileEntry | undefined {
  const visited = new Set<string>();
  let target = start.hardLink;
  for (;;) {
    const segments = segmentsOf(target);
    if (segments.includes("..") || !startsWithSegments(segments, prefix)) return undefined;
    const name = segments.slice(prefix.length).join("/");
    const entry = byName.get(name);
    if (!entry || visited.has(name)) return undefined;
    if ("content" in entry) return entry;
    if (!("hardLink" in entry)) return undefined;
    visited.add(name);
    target = entry.hardLink;
  }
}

/**
 * Refuse an entry whose parent path crosses a symbolic link or a non-directory
 * on disk: the path is confined as text, but a checked-out link would carry
 * every rm, mkdir, write and symlink below it outside the module.
 */
function assertConfined(dir: string, entryPath: string): void {
  const segments = entryPath.split("/").slice(0, -1);
  let current = dir;
  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink()) {
      throw new Error(
        `'${path.relative(dir, current)}' is a symbolic link on disk; staging below it would write outside the module. Replace it with a directory.`,
      );
    }
    if (!stat.isDirectory()) {
      throw new Error(`'${path.relative(dir, current)}' exists on disk and is not a directory.`);
    }
  }
}

/** Replace `abs` in one step, so a concurrent reader sees the old file or the new
 *  one and never a partial write; a link left at the path is replaced, not
 *  written through. */
function replaceEntry(abs: string, write: (temp: string) => void): void {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const temp = `${abs}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    write(temp);
    fs.renameSync(temp, abs);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

/**
 * Fetch one file entry from its source's archive and write it, once its bytes
 * and execute bit match the pin. Throws naming what did not match; an archive
 * that could not be obtained throws {@link ArchiveFetchError}.
 */
async function stageFileEntry(
  dir: string,
  source: ModuleSource,
  entry: Extract<SourceEntry, { kind: "file" }>,
  archives: ArchiveReader,
): Promise<void> {
  if (!entry.pin) {
    throw new Error("the entry is not pinned — run `telo release stage --pin` to write its sha256 and executable");
  }
  assertConfined(dir, entry.path);
  const url = resolveSourceUrl(source, entry.upstream);
  const { content, executable } = await extractMember(archives, source, url, entry.member);
  const digest = sha256Hex(content);
  const served = servedBy(archives.sourceMirror?.());
  if (digest !== entry.pin.sha256) {
    throw new ArchiveContentError(
      `member '${entry.member}' hashes to sha256 ${digest}, but the pin is ${entry.pin.sha256}${served}`,
    );
  }
  if (executable !== entry.pin.executable) {
    throw new ArchiveContentError(
      `member '${entry.member}' is ${executable ? "" : "not "}executable, but the pin says executable: ${entry.pin.executable}${served}`,
    );
  }
  try {
    replaceEntry(path.join(dir, entry.path), (temp) => {
      fs.writeFileSync(temp, content);
      fs.chmodSync(temp, executable ? 0o755 : 0o644);
    });
  } catch (err) {
    // Windows refuses to replace a library another process has staged and loaded.
    if ((await checkStagedEntry(dir, source, entry)).state !== "match") throw err;
  }
}

/**
 * Fetch one directory entry from its source's archive and put it in place whole,
 * once its digest matches the pin. Throws as {@link stageFileEntry} does.
 */
async function stageDirectoryEntry(
  dir: string,
  source: ModuleSource,
  entry: Extract<SourceEntry, { kind: "directory" }>,
  archives: ArchiveReader,
): Promise<void> {
  if (!entry.pin) {
    throw new Error("the entry is not pinned — run `telo release stage --pin` to write its sha256");
  }
  assertConfined(dir, entry.path);
  const url = resolveSourceUrl(source, entry.upstream);
  const { files, sha256 } = await extractDirectory(archives, source, url, entry.member, entry);
  if (sha256 !== entry.pin.sha256) {
    throw new ArchiveContentError(
      `member '${entry.member}' hashes to sha256 ${sha256} as a directory, but the pin is ` +
        `${entry.pin.sha256}${servedBy(archives.sourceMirror?.())}`,
    );
  }
  await replaceDirectory(
    path.join(dir, entry.path),
    files,
    async () => (await checkStagedEntry(dir, source, entry)).state === "match",
  );
}

/** Create one link entry, unless it is already stored as declared. */
function stageLinkEntry(dir: string, entry: Extract<SourceEntry, { kind: "link" }>): void {
  assertConfined(dir, entry.path);
  const abs = path.join(dir, entry.path);
  const existing = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink() && fs.readlinkSync(abs) === entry.target) return;
  replaceEntry(abs, (temp) => fs.symlinkSync(entry.target, temp));
}

/** What a staged entry is once {@link ensureStagedEntry} returns: staging leaves
 *  nothing short of a match, and an unpinned entry is never staged. */
export type EnsuredEntryState = Extract<StagedEntryState, { state: "match" | "unpinned" }>;

export interface StagingOptions {
  /** One reader per resolution, so entries from one archive fetch it once. */
  readonly archives?: ArchiveReader;
  /** Receives one line when a fetch starts — a first run can wait minutes. */
  readonly log?: Logger;
}

/**
 * Bring one staged entry to its pin, staging it when it is missing or no longer
 * matches — following a link through its source to the file it leads to, and
 * creating the links on the way.
 *
 * An unpinned entry is returned as it is, never staged: nothing could verify what
 * a fetch returned. No process locks the module directory: a file or a directory
 * is fetched, checked against its pin, written whole under a name of this
 * process's own and renamed into place, so a reader sees the old one or the
 * staged one and never a partial write, and two processes staging one entry at
 * once each write the same bytes; a copy another process put there first stands
 * when this one cannot replace it. Within a process one staging per entry runs at a time, and the archive reader
 * fetches an archive once.
 */
export async function ensureStagedEntry(
  dir: string,
  source: ModuleSource,
  entry: SourceEntry,
  options: StagingOptions = {},
): Promise<EnsuredEntryState> {
  const before = await checkStagedEntry(dir, source, entry);
  if (before.state === "match" || before.state === "unpinned") return before;

  const links: Extract<SourceEntry, { kind: "link" }>[] = [];
  let current: SourceEntry | undefined = entry;
  while (current?.kind === "link") {
    const link: Extract<SourceEntry, { kind: "link" }> = current;
    if (links.some((seen) => seen.path === link.path)) {
      throw new Error(`the link '${entry.path}' of source '${source.name}' leads back to '${link.path}'`);
    }
    links.push(link);
    current = source.entries.find((candidate) => candidate.path === link.resolved);
    if (!current) {
      throw new Error(`the link '${link.path}' of source '${source.name}' leads to no entry of that source`);
    }
  }
  const staged = current;
  if (!staged.pin) return { state: "unpinned" };
  const url = resolveSourceUrl(source, staged.upstream);
  const archives = options.archives ?? createArchiveReader();
  const log = options.log ?? NOOP_LOGGER;

  await singleFlight(path.resolve(dir, staged.path), async () => {
    if ((await checkStagedEntry(dir, source, staged)).state === "match") return;
    log.info(`staging '${staged.path}' of the module at ${dir} from ${url}`, {
      "telo.staging.module": dir,
      "telo.staging.entry": staged.path,
      "telo.staging.url": url,
    });
    if (staged.kind === "directory") await stageDirectoryEntry(dir, source, staged, archives);
    else await stageFileEntry(dir, source, staged, archives);
  });
  for (const link of links.reverse()) stageLinkEntry(dir, link);
  return { state: "match" };
}

/** Stagings of one entry in flight in this process, by its absolute path: they
 *  share one staging rather than each writing it. */
const stagingsInFlight = new Map<string, Promise<void>>();

function singleFlight(key: string, work: () => Promise<void>): Promise<void> {
  const pending = stagingsInFlight.get(key);
  if (pending) return pending;
  const started = work().finally(() => stagingsInFlight.delete(key));
  stagingsInFlight.set(key, started);
  return started;
}
