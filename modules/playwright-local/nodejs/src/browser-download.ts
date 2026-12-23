import type { ResourceContext } from "@telorun/sdk";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import type { PlaywrightLibrary } from "./playwright-library.js";

/** Where a download is put together; renamed to the build's own name once whole. */
const PARTIAL_PREFIX = ".partial-";
/** A partial download this old was left by a process that ended during it. */
const ABANDONED_MS = 24 * 3_600_000;
/** How long a server may send nothing. */
const STALL_MS = 60_000;

/**
 * The executable of the `name` build playwright-core is made for, downloaded into
 * `directory` when it is not there. Replicas sharing the directory may download at once:
 * each builds its own copy and the first one in place stands.
 */
export async function downloadedBrowser(
  { core }: PlaywrightLibrary,
  name: string,
  directory: string,
  ctx: Pick<ResourceContext, "log" | "clock">,
  signal: AbortSignal,
): Promise<string> {
  const build = core.registry.registry.findExecutable(name);
  const upstreamPath = build.executablePath();
  if (upstreamPath === undefined || build.downloadURLs.length === 0) {
    throw new Error(`Playwright offers no ${build.title} build for this machine (${process.platform} ${process.arch}); set \`executable\`.`);
  }
  // The archive's name holds the system and processor, which replicas may differ in.
  const home = path.join(directory, `${path.basename(build.directory)}-${path.posix.basename(build.downloadURLs[0]!, ".zip")}`);
  const executable = path.join(home, path.relative(build.directory, upstreamPath));
  if (await exists(executable)) return executable;

  await mkdir(directory, { recursive: true });
  await removeAbandoned(directory, ctx.clock.now());
  const partial = path.join(directory, `${PARTIAL_PREFIX}${randomUUID()}`);
  const archive = path.join(partial, "archive.zip");
  const unpacked = path.join(partial, "build");
  ctx.log.info("Downloading the browser.", { browser: build.title, directory: home });
  try {
    await mkdir(unpacked, { recursive: true });
    await fetchFirst(core, build.downloadURLs, archive, signal);
    await core.utils.extractZip(archive, { dir: unpacked });
    signal.throwIfAborted();
    try {
      await rename(unpacked, home);
    } catch (err) {
      if (!(await exists(executable))) throw err;
    }
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
  if (!(await exists(executable))) throw new Error(`The downloaded ${build.title} holds no ${path.relative(home, executable)}.`);
  return executable;
}

/** The first of `urls`, mirrors of one file, that answers it whole. */
async function fetchFirst(core: PlaywrightLibrary["core"], urls: readonly string[], file: string, signal: AbortSignal): Promise<void> {
  const failures: string[] = [];
  for (const url of urls) {
    try {
      return await fetchTo(core, url, file, signal);
    } catch (err) {
      signal.throwIfAborted();
      failures.push(`${url}: ${(err as Error).message}`);
    }
  }
  throw new Error(`The browser could not be downloaded (${failures.join("; ")}).`);
}

async function fetchTo(core: PlaywrightLibrary["core"], url: string, file: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let stop = (): void => {};
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = core.utils.httpRequest({ url, socketTimeout: STALL_MS }, resolve, reject);
      stop = () => {
        request.cancel(new Error("The download was stopped."));
        reject(new Error("The download was stopped."));
      };
      signal.addEventListener("abort", stop, { once: true });
    });
    if (response.statusCode !== 200) {
      response.destroy();
      throw new Error(`the server answered ${response.statusCode}`);
    }
    await pipeline(response, createWriteStream(file), { signal });
    const expected = Number(response.headers["content-length"] ?? Number.NaN);
    const { size } = await stat(file);
    if (!Number.isNaN(expected) && size !== expected) throw new Error(`${size} of ${expected} bytes arrived`);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

async function removeAbandoned(directory: string, now: number): Promise<void> {
  for (const entry of await readdir(directory)) {
    if (!entry.startsWith(PARTIAL_PREFIX)) continue;
    const partial = path.join(directory, entry);
    const found = await statOf(partial);
    if (found && now - found.mtimeMs > ABANDONED_MS) await rm(partial, { recursive: true, force: true });
  }
}

async function exists(file: string): Promise<boolean> {
  return (await statOf(file)) !== undefined;
}

async function statOf(file: string): Promise<{ mtimeMs: number } | undefined> {
  try {
    return await stat(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}
