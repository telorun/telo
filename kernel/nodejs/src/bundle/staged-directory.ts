/**
 * A native directory on disk: measuring one against its pin, and putting a whole
 * one in place.
 */

import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import {
  computeDirectoryDigest,
  isPayloadLink,
  listPayloadFiles,
  type LayerEntry,
  type PayloadFile,
  type PayloadPinnedFile,
} from "./files-integrity.js";
import { describeLayerViolations, findLayerViolations, type EntryScope } from "./layer-entry-rules.js";

/** The entry rules of a layer, over one directory alone. */
export const DIRECTORY_SCOPE: EntryScope = { root: "the directory", set: "the directory" };

/** The digest of the directory at `abs`, or why it has none. */
export type DirectoryMeasure = { readonly digest: string } | { readonly problem: string };

/** Hash the directory at `abs` as its pin was computed, one file at a time. */
export async function measureDirectory(
  abs: string,
  options: { executeBits: boolean },
): Promise<DirectoryMeasure> {
  const entries: (PayloadFile | PayloadPinnedFile)[] = [];
  const walk = async (prefix: string): Promise<string | undefined> => {
    for (const entry of await fsp.readdir(path.join(abs, prefix), { withFileTypes: true })) {
      const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const file = path.join(abs, name);
      if (entry.isDirectory()) {
        const problem = await walk(name);
        if (problem) return problem;
      } else if (entry.isSymbolicLink()) {
        entries.push({ name, link: (await fsp.readlink(file)).replace(/\\/g, "/") });
      } else if (entry.isFile()) {
        const hash = createHash("sha256");
        const { mode } = await fsp.lstat(file);
        await pipeline(fs.createReadStream(file), hash);
        entries.push({ name, sha256: hash.digest("hex"), executable: (mode & 0o111) !== 0 });
      } else {
        return `holds '${name}', which is neither a file nor a symbolic link`;
      }
    }
    return undefined;
  };
  try {
    const problem = await walk("");
    if (problem) return { problem };
  } catch (err) {
    // Another process replacing the directory moves it aside while it is read.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { problem: "changed while it was read" };
    throw err;
  }
  return { digest: await computeDirectoryDigest(entries, options) };
}

/** Why the directory at `abs`, which no source stages, could not ship as it is:
 *  what publish refuses of it, or `undefined`. Reads no file. */
export async function directoryProblem(abs: string): Promise<string | undefined> {
  const names = await listPayloadFiles(abs);
  if (names.length === 0) return "it holds no file";
  const entries: LayerEntry[] = [];
  for (const name of names) {
    const file = path.join(abs, name);
    const stat = await fsp.lstat(file);
    if (stat.isSymbolicLink()) entries.push({ name, link: (await fsp.readlink(file)).replace(/\\/g, "/") });
    else if (stat.isFile()) entries.push({ name, sha256: "", executable: false });
    else return `'${name}' is neither a file nor a symbolic link`;
  }
  const violations = findLayerViolations(entries, undefined, DIRECTORY_SCOPE);
  return violations.length > 0 ? describeLayerViolations(violations) : undefined;
}

/** How often a rename may lose to another process staging the same directory. */
const REPLACE_ATTEMPTS = 5;

/**
 * Put a directory holding exactly `files` at `abs`: built whole beside it, under
 * a name of this process's own, and renamed into place, so a reader sees the old
 * directory or the new one and never a partial one. A copy another process put
 * there first stands when `matches` accepts it.
 */
export async function replaceDirectory(
  abs: string,
  files: readonly PayloadFile[],
  matches: () => Promise<boolean>,
): Promise<void> {
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  const own = `${abs}.${process.pid}.${randomBytes(4).toString("hex")}`;
  const built = `${own}.tmp`;
  const aside = `${own}.old`;
  try {
    await buildDirectory(built, files);
    for (let attempt = 1; ; attempt++) {
      const refused = await rename(built, abs);
      if (!refused || (await matches())) return;
      if (attempt === REPLACE_ATTEMPTS) throw refused;
      // What stands is not a copy of this directory: it is moved aside whole, and
      // back when nothing could take its place.
      const kept = await rename(abs, aside);
      if (kept?.code === "ENOENT") continue;
      if (kept) throw kept;
      const failed = await rename(built, abs);
      if (failed && !fs.lstatSync(abs, { throwIfNoEntry: false })) {
        await fsp.rename(aside, abs);
        throw failed;
      }
      await fsp.rm(aside, { recursive: true, force: true });
      if (!failed) return;
    }
  } finally {
    await fsp.rm(built, { recursive: true, force: true });
  }
}

async function rename(from: string, to: string): Promise<NodeJS.ErrnoException | undefined> {
  return fsp.rename(from, to).then(
    () => undefined,
    (err: NodeJS.ErrnoException) => err,
  );
}

/** Write `files` into the new directory `root`: files first, so nothing is ever
 *  written through a link, and each path once, so two names a case-insensitive
 *  filesystem takes for one are an error rather than one file lost. */
async function buildDirectory(root: string, files: readonly PayloadFile[]): Promise<void> {
  await fsp.mkdir(root);
  const made = new Set<string>([root]);
  const place = async (name: string): Promise<string> => {
    const file = path.join(root, name);
    const parent = path.dirname(file);
    if (!made.has(parent)) {
      await fsp.mkdir(parent, { recursive: true });
      made.add(parent);
    }
    return file;
  };
  for (const file of files) {
    if (isPayloadLink(file)) continue;
    const at = await place(file.name);
    await fsp.writeFile(at, file.content, { flag: "wx" });
    await fsp.chmod(at, file.executable ? 0o755 : 0o644);
  }
  for (const file of files) {
    if (isPayloadLink(file)) await fsp.symlink(file.link, await place(file.name), "file");
  }
}
