import type { Clock, Logger } from "@telorun/sdk";
import { lstat, mkdir, open, readdir, rename, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { NotABlobFile, readHeader, unversionedTag } from "./blob-file.js";
import {
  EARLIER_STAGING,
  NONE,
  TRASH_DIRECTORY,
  UNVERSIONED_FILE,
  VERSION_FILE,
  abandonedFile,
  contentFile,
  freshName,
  isUnversioned,
  placeAt,
  tagOf,
  type BlobPlace,
  type State,
} from "./blob-layout.js";
import { BlobStates } from "./blob-states.js";
import { codeOf, exists, missing, removeDead, removeFile, step, whileRefused } from "./filesystem-step.js";

/** A blob as its file was found, the file closed again. */
export interface StoredBlob {
  etag: string;
  size: number;
  contentType: string;
}

/** A blob file open for reading, and where its content begins. */
export interface OpenBlob extends StoredBlob {
  handle: FileHandle;
  start: number;
}

/**
 * The files of a root's blobs over the states of `blob-states.ts` (normative:
 * `docs/store.md`). Content is written where it is read and never moved, so a
 * name is removed only once nothing can make it the blob again: after the state
 * naming it was replaced, or after a sweep marked it abandoned and replaced the
 * state its writer may still be aiming at.
 *
 * A blob from before versions is one file at the blob's base path, and has no
 * head. The first commit over it makes one.
 */
export class BlobVersions {
  private readonly trash: string;
  private readonly states: BlobStates;

  constructor(
    private readonly root: string,
    private readonly clock: Clock,
    private readonly log: Logger,
  ) {
    this.trash = path.join(root, TRASH_DIRECTORY);
    this.states = new BlobStates(this.trash, clock, log);
  }

  /** The current version of a blob. */
  async current(place: BlobPlace, key: string): Promise<StoredBlob | undefined> {
    const opened = await this.open(place, key);
    if (!opened) return undefined;
    await opened.handle.close();
    const { etag, size, contentType } = opened;
    return { etag, size, contentType };
  }

  /** Opens the current version, looking for it again when its content is gone:
   *  replaced meanwhile, unless the blob is still in the same state. */
  private async open(place: BlobPlace, key: string): Promise<OpenBlob | undefined> {
    let state = await this.states.find(place);
    for (;;) {
      if (state?.what === NONE) return undefined;
      const opened = await this.openContent(place, key, state);
      if (opened) return opened;
      const now = await this.states.find(place);
      if (now?.name === state?.name) {
        if (!state || isUnversioned(state.what)) return undefined;
        throw new Error(
          `BlobFs.Store: the blob under '${key}' has no content — '${contentFile(place, state.what)}' is gone.`,
        );
      }
      state = now;
    }
  }

  /** Opens the version tagged `etag` if it is still there. */
  async openTagged(place: BlobPlace, key: string, etag: string): Promise<OpenBlob | undefined> {
    const opened = await this.openContent(place, key, { what: etag.slice(1, -1) });
    if (opened && opened.etag !== etag) {
      await opened.handle.close();
      return undefined;
    }
    return opened;
  }

  /** Opens the content of `state`, or the file at the base path for none. */
  private async openContent(
    place: BlobPlace,
    key: string | undefined,
    state: Pick<State, "what"> | undefined,
  ): Promise<OpenBlob | undefined> {
    const file = state ? contentFile(place, state.what) : place.base;
    let handle: FileHandle;
    try {
      handle = await whileRefused(this.clock, () => open(file, "r"));
    } catch (err) {
      if (missing(err)) return undefined;
      throw err;
    }
    try {
      const header = await readHeader(handle, file, key);
      const start = header.line.byteLength;
      const size = (await handle.stat()).size - start;
      const etag = file === place.base ? `"${unversionedTag(header, size)}"` : `"${state!.what}"`;
      return { handle, start, etag, size, contentType: header.contentType };
    } catch (err) {
      await handle.close();
      throw err;
    }
  }

  /** What the file at the base path is, as a state says it, or nothing when there is
   *  none. One that is no blob is raised, unless `replace` takes it for none. */
  private async unversioned(
    place: BlobPlace,
    key: string | undefined,
    replace?: (err: NotABlobFile) => void,
  ): Promise<string | undefined> {
    let opened: OpenBlob | undefined;
    try {
      opened = await this.openContent(place, key, undefined);
    } catch (err) {
      if (!replace || !(err instanceof NotABlobFile)) throw err;
      replace(err);
    }
    await opened?.handle.close();
    return opened?.etag.slice(1, -1);
  }

  /**
   * Makes `version`, whose content is written, the blob: false when the blob does
   * not have the tag `ifMatch`. Without one, a put that loses to another replaces
   * what that one left. Throws, with nothing stored, when a sweep took the content
   * for a dead writer's.
   */
  async commit(place: BlobPlace, key: string, version: string, ifMatch?: string): Promise<boolean> {
    const notAbandoned = async () => {
      // In this order: a sweep removes the content before its mark.
      if (
        (await exists(this.clock, abandonedFile(place, version))) ||
        !(await exists(this.clock, contentFile(place, version)))
      ) {
        throw abandoned(key);
      }
    };
    for (;;) {
      const over = await this.states.find(place);
      let replaced = over?.what;
      if (over) {
        if (ifMatch !== undefined && !(await this.holds(place, over, ifMatch))) return false;
      } else {
        const replace = (err: NotABlobFile) =>
          this.log.warn("Unreadable file replaced", { "file.path": place.base }, { error: err });
        // A conditional put has no tag to match on what is no blob.
        replaced = await this.unversioned(place, key, ifMatch === undefined ? replace : undefined);
        if (ifMatch !== undefined) {
          if (replaced === undefined || tagOf(replaced) !== ifMatch) return false;
          // Gives the blob from before versions a state to be replaced.
          await this.states.commit(place, undefined, replaced);
          continue;
        }
      }
      if (!(await this.states.commit(place, over, version, notAbandoned))) continue;
      if (replaced !== undefined && replaced !== NONE && replaced !== version) await this.discard(contentFile(place, replaced));
      return true;
    }
  }

  /** Whether the blob in `state` has the tag `ifMatch`. */
  private async holds(place: BlobPlace, state: State, ifMatch: string): Promise<boolean> {
    if (tagOf(state.what) !== ifMatch) return false;
    // Without its file such a state is no blob, and no delete removes the file first.
    return !isUnversioned(state.what) || exists(this.clock, place.base);
  }

  /** Removes a blob. A file at the base path goes before the head, and only once
   *  no state makes it the blob, so neither a crash nor a paused writer brings it
   *  back. */
  async remove(place: BlobPlace): Promise<void> {
    if (!(await exists(this.clock, place.base)) && !(await exists(this.clock, place.head))) return;
    await mkdir(this.trash, { recursive: true });
    while (await exists(this.clock, place.base)) {
      const over = await this.states.find(place);
      if (over && !isUnversioned(over.what)) break;
      if (await this.states.commit(place, over, NONE)) break;
    }
    await removeFile(this.clock, place.base);
    await this.states.moveOut(place.head, (head) =>
      // What this leaves, no state names: a sweep takes it.
      this.states.bestEffort(head, async () => {
        const last = await this.states.findMoved(head);
        if (last && last.what !== NONE) await removeFile(this.clock, contentFile(place, last.what));
      }),
    );
  }

  /** Makes the root ready for a commit: the trash, and a plain file where earlier
   *  releases stage theirs, so one still running fails its puts instead of
   *  storing blobs no state names. */
  async prepareRoot(): Promise<void> {
    await mkdir(this.trash, { recursive: true });
    const earlier = path.join(this.root, EARLIER_STAGING);
    while (!(await exists(this.clock, earlier)) || (await isDirectory(earlier))) {
      const dead = path.join(this.trash, freshName());
      try {
        // The trailing separator refuses a file another process put here since. Windows drops
        // it: such a file goes to the trash as well, and is made again.
        await step(this.clock, () => rename(earlier + path.sep, dead), earlier);
      } catch (err) {
        if (codeOf(err) !== "ENOTDIR") throw err;
      }
      await this.states.bestEffort(dead, (directory) => removeDead(this.clock, directory));
      try {
        await (await open(earlier, "wx")).close();
      } catch (err) {
        if (codeOf(err) !== "EEXIST") throw err;
      }
    }
  }

  /** Removes the dead directories no process finished emptying. */
  async sweepTrash(): Promise<void> {
    for (const name of await readdir(this.trash)) {
      const entry = path.join(this.trash, name);
      try {
        await removeDead(this.clock, entry);
      } catch (err) {
        this.log.warn("Stale files not removed", { "file.path": entry }, { error: err });
      }
    }
  }

  /** Removes the content files that are no blob beneath one of the root's 256
   *  first-level directories. */
  async sweepContent(directory: string, cutoff: number): Promise<void> {
    for (const leaf of await readdir(directory)) {
      if (!/^[0-9a-f]{2}$/.test(leaf)) continue;
      try {
        const names = new Set(await readdir(path.join(directory, leaf)));
        const versions = new Map<string, { written: string[]; marked: string[] }>();
        for (const name of names) {
          const [, blob, version, mark] = VERSION_FILE.exec(name) ?? [];
          const owner = blob ?? (UNVERSIONED_FILE.test(name) && names.has(`${name}.head`) ? name : undefined);
          if (owner === undefined) continue;
          const found = versions.get(owner) ?? { written: [], marked: [] };
          versions.set(owner, found);
          if (version !== undefined) (mark ? found.marked : found.written).push(version);
        }
        for (const [blob, { written, marked }] of versions) {
          const place = placeAt(path.join(directory, leaf, blob));
          try {
            // First: of a blob whose state cannot be told, nothing is removed.
            await this.sweepVersions(place, written, cutoff);
            for (const version of marked) {
              if (!written.includes(version)) await this.removeMark(place, version);
            }
            if (names.has(blob)) await this.sweepReplaced(place, cutoff);
          } catch (err) {
            this.log.warn("Stale files not removed", { "file.path": place.base }, { error: err });
          }
        }
      } catch (err) {
        this.log.warn("Stale files not removed", { "file.path": path.join(directory, leaf) }, { error: err });
      }
    }
  }

  /** Removes a mark whose content was gone when the directory was listed. */
  private async removeMark(place: BlobPlace, version: string): Promise<void> {
    if (await exists(this.clock, contentFile(place, version))) return;
    await removeFile(this.clock, abandonedFile(place, version));
  }

  /**
   * Removes those of `written` that no writer has touched since `cutoff` and are
   * not the blob. The order is the protocol's: a writer that missed the mark had
   * claimed the state found after the mark was made, or one before it, and the
   * commit over that state fails whatever such a writer does next.
   */
  private async sweepVersions(place: BlobPlace, written: string[], cutoff: number): Promise<void> {
    if (written.length === 0) return;
    let current = await this.states.find(place);
    let dead: string[] = [];
    for (const version of written) {
      if (version === current?.what) continue;
      if (await untouchedSince(contentFile(place, version), cutoff)) dead.push(version);
    }
    if (dead.length === 0) return;
    for (const version of dead) await (await open(abandonedFile(place, version), "a")).close();
    for (;;) {
      current = await this.states.find(place);
      dead = dead.filter((version) => version !== current?.what);
      if (dead.length === 0) return;
      // The same blob in a new state; with no head, the file from before versions or none.
      // One that cannot be read says neither, and only a caller may replace it.
      const what = current?.what ?? (await this.unversioned(place, undefined)) ?? NONE;
      if (await this.states.commit(place, current, what)) break;
    }
    for (const version of dead) {
      await this.states.removeUnplaced(place, version);
      await removeFile(this.clock, contentFile(place, version));
      await removeFile(this.clock, abandonedFile(place, version));
    }
  }

  /** Removes the file of an unversioned blob whose writer died between replacing
   *  it and removing it. A blob that is anything else never is that file again. */
  private async sweepReplaced(place: BlobPlace, cutoff: number): Promise<void> {
    if (!(await untouchedSince(place.base, cutoff))) return;
    const state = await this.states.find(place);
    if (state && !isUnversioned(state.what)) await removeFile(this.clock, place.base);
  }

  /** Removes the content of a version that is not the blob any more, or never
   *  was. What cannot be removed is left to a sweep. */
  async discard(file: string): Promise<void> {
    await this.states.bestEffort(file, (entry) => removeFile(this.clock, entry));
  }
}

/** What a put raises when a sweep took its content for a dead writer's. */
function abandoned(key: string): Error {
  return new Error(
    `BlobFs.Store: the put of '${key}' was taken for abandoned, as one that writes nothing for ` +
      `24 hours is — nothing was stored.`,
  );
}

async function isDirectory(entry: string): Promise<boolean> {
  try {
    return (await lstat(entry)).isDirectory();
  } catch (err) {
    if (missing(err)) return false;
    throw err;
  }
}

/** Whether `entry` is still there and was last modified by `cutoff`. */
async function untouchedSince(entry: string, cutoff: number): Promise<boolean> {
  try {
    return (await lstat(entry)).mtimeMs <= cutoff;
  } catch (err) {
    if (missing(err)) return false;
    throw err;
  }
}
