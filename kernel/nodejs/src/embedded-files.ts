/**
 * The files of its module a resource was handed — an embedded asset, a path, a
 * file its controller resolved, a browser entry — and whether a rebuild would
 * read something else now: what the graph of a load says nothing of.
 */
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserEntryFiles } from "@telorun/sdk";

export class EmbeddedFiles {
  /** When each file or directory was first read, on the host's clock, by its path. */
  private readonly read = new Map<string, number>();
  private readonly entries = new Map<string, { readonly digest: string; readonly again: () => Promise<BrowserEntryFiles> }>();

  /** What `uri` names was read at `readAt`, the host's time just before. */
  file(uri: string, readAt: number): void {
    if (!uri.startsWith("file:")) return;
    const file = fileURLToPath(uri);
    if (!this.read.has(file)) this.read.set(file, readAt);
  }

  /** The browser entry `again` resolves was handed over. */
  browserEntry(files: BrowserEntryFiles, again: () => Promise<BrowserEntryFiles>): void {
    this.entries.set(files.specifier, { digest: files.digest, again });
  }

  /** Whether any of it but the applications at `run`, which answer for their own
   *  files, reads differently now. A browser entry that does not build any more
   *  fails as it would for whoever asks for it again. */
  async changed(run: ReadonlySet<string> = new Set()): Promise<boolean> {
    for (const [file, readAt] of this.read) if (!run.has(file) && (await changedSince(file, readAt))) return true;
    for (const { digest, again } of this.entries.values()) if ((await again()).digest !== digest) return true;
    return false;
  }
}

/** `visited` holds the real path of everything looked at beneath one file: a link
 *  leading back to one says nothing more. */
async function changedSince(file: string, instant: number, visited: Set<string> = new Set()): Promise<boolean> {
  try {
    const real = await fs.realpath(file);
    if (visited.has(real)) return false;
    visited.add(real);
    const { mtimeMs, ctimeMs } = await fs.stat(file);
    if (Math.max(mtimeMs, ctimeMs) > instant) return true;
    const entries = await fs.readdir(file, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOTDIR") return [];
      throw error;
    });
    for (const entry of entries) if (await changedSince(path.join(file, entry.name), instant, visited)) return true;
    return false;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // A link in a directory leading only to itself holds nothing to read.
    if (code === "ELOOP" && visited.size > 0) return false;
    // And one leading to nothing has nothing, unless what it led to went since.
    if (code === "ENOENT" && visited.size > 0) return wentSince(file, instant);
    // Gone, or unreadable now: another read of it finds something else.
    if (code !== undefined) return true;
    throw error;
  }
}

/** Whether what the link `link` leads to, which is not there, may have been at
 *  `instant`: the link, or the directory the way there ends in, changed since. */
async function wentSince(link: string, instant: number): Promise<boolean> {
  let at = link;
  for (let missing = false; ; ) {
    const found = await (missing ? fs.stat(at) : fs.lstat(at)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
      throw error;
    });
    if (!found) {
      missing = true;
      at = path.dirname(at);
      continue;
    }
    if (Math.max(found.mtimeMs, found.ctimeMs) > instant) return true;
    if (missing || !found.isSymbolicLink()) return false;
    at = path.resolve(path.dirname(at), await fs.readlink(at));
  }
}
