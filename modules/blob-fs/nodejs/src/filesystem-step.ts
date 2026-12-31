import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { Clock } from "@telorun/sdk";
import { KEPT_LONGEST } from "./blob-layout.js";

/** How often a step is tried again, and how long the first wait is; each wait
 *  doubles up to the longest. Some four seconds in all. The longest is short: on a
 *  busy name each try may meet another short hold, so tries count, not the wait. */
const TRIES = 45;
const FIRST_WAIT_MS = 10;
const LONGEST_WAIT_MS = 100;

/** What a system answers for a moment only: Windows while another process holds
 *  the name or something beneath it open, macOS for a rename under contention.
 *  Elsewhere the same codes are a real refusal. */
const MOMENTARY: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  win32: ["EPERM", "EACCES", "EBUSY"],
  darwin: ["EINVAL"],
};

export const codeOf = (err: unknown) => (err as NodeJS.ErrnoException).code ?? "";

export const missing = (err: unknown) => codeOf(err) === "ENOENT";

const notEmpty = (err: unknown) => ["ENOTEMPTY", "EEXIST"].includes(codeOf(err));

/** Whether the same call may succeed when made again shortly. */
export const momentary = (err: unknown) => MOMENTARY[process.platform]?.includes(codeOf(err)) ?? false;

/** Waits before try `attempt` + 1; false once every try is spent. */
export async function waitForTry(clock: Clock, attempt: number): Promise<boolean> {
  if (attempt >= TRIES) return false;
  const ms = Math.min(FIRST_WAIT_MS * 2 ** attempt, LONGEST_WAIT_MS);
  await new Promise<void>((resolve) => void clock.schedule(ms, resolve));
  return true;
}

/** Runs a look-up, again while the system refuses it for a moment: such a name
 *  is neither there nor gone. */
export async function whileRefused<T>(clock: Clock, run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (!momentary(err) || !(await waitForTry(clock, attempt))) throw err;
    }
  }
}

export async function exists(clock: Clock, file: string): Promise<boolean> {
  try {
    await whileRefused(clock, () => lstat(file));
    return true;
  } catch (err) {
    if (missing(err)) return false;
    throw err;
  }
}

/** The names in a directory, or nothing when it is missing. */
export async function listing(clock: Clock, directory: string): Promise<string[] | undefined> {
  try {
    return await whileRefused(clock, () => readdir(directory));
  } catch (err) {
    if (missing(err)) return undefined;
    throw err;
  }
}

/** Runs one call that makes, moves or removes a name: true once done, false when
 *  `needs`, the entry it cannot do without, is gone. A momentary refusal does not
 *  say which, so it is looked for. */
export async function step(
  clock: Clock,
  run: () => Promise<unknown>,
  needs: string,
): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      await run();
      return true;
    } catch (err) {
      if (missing(err)) return false;
      if (!momentary(err)) throw err;
      if (!(await exists(clock, needs))) return false;
      if (!(await waitForTry(clock, attempt))) throw err;
    }
  }
}

/** Removes a file; one that is gone already is fine. */
export async function removeFile(clock: Clock, file: string): Promise<void> {
  await step(clock, () => unlink(file), file);
}

/** Removes a directory unless something is in it. */
export async function removeUnused(clock: Clock, directory: string): Promise<void> {
  try {
    await step(clock, () => rmdir(directory), directory);
  } catch (err) {
    if (!notEmpty(err)) throw err;
  }
}

/** Empties and removes a dead directory, or removes a dead file. `next` and
 *  `states` go last, so that a rename which found its parent directory before that
 *  was moved still fails. */
export async function removeDead(clock: Clock, directory: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    let entries;
    try {
      entries = await whileRefused(clock, () => readdir(directory, { withFileTypes: true }));
    } catch (err) {
      if (missing(err)) return;
      if (codeOf(err) === "ENOTDIR") return removeFile(clock, directory);
      throw err;
    }
    const last = entries.filter(({ name }) => KEPT_LONGEST.includes(name));
    for (const entry of [...entries.filter((each) => !last.includes(each)), ...last]) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await removeDead(clock, file);
      else await removeFile(clock, file);
    }
    try {
      await step(clock, () => rmdir(directory), directory);
      return;
    } catch (err) {
      // Something was made in it since it was listed, or is pending deletion.
      if (!notEmpty(err) || !(await waitForTry(clock, attempt))) throw err;
    }
  }
}
