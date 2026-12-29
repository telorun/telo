import { createHash, randomBytes } from "node:crypto";
import path from "node:path";

/** Where dead directories are emptied, under the root. */
export const TRASH_DIRECTORY = ".trash";
/** Where the releases that wrote one file per blob staged theirs. */
export const EARLIER_STAGING = ".tmp";

/** What a state says when there is no blob. */
export const NONE = "none";

const STATE = /^([0-9a-f]{32}|v1-[0-9a-f]{32}|none)\.[0-9a-f]{32}$/;
/** A content file's name, or its mark's: the blob's 60 hex digits, the version,
 *  and `.abandoned` for the mark. */
export const VERSION_FILE = /^([0-9a-f]{60})\.([0-9a-f]{32})(\.abandoned)?$/;

/** The name of a file from before versions. */
export const UNVERSIONED_FILE = /^[0-9a-f]{60}$/;

/** 32 hex digits no other write will ever use. */
export const freshName = () => randomBytes(16).toString("hex");

const STATES = "states";
/** The empty file in a state that is known to have been current. */
const COMMITTED = "committed";
/** The directory in a state holding one empty file, named for the state after it. */
const NEXT = "next";

/** The names a dead directory loses last: a claim still aimed at one of them
 *  fails for as long as it holds something. */
export const KEPT_LONGEST: readonly string[] = [NEXT, STATES];

/** The files of one blob. */
export interface BlobPlace {
  /** The path every other name of the blob starts with; before versions, the
   *  blob itself was the file here. */
  base: string;
  head: string;
  /** Holds one directory per state; missing, the blob has no head. */
  states: string;
}

/** One state of a blob: what the blob was, from one commit to the next. */
export interface State {
  /** The state's directory: `what`, a dot and 32 hex digits never used again. */
  name: string;
  /** A version, `v1-<32 hex>` for the file at the base path, or {@link NONE}. */
  what: string;
}

/** Where the blob under `key` lives: the lower-case hex SHA-256 of the key,
 *  split 2 / 2 / 60. Any valid key maps to a path of fixed shape, so no key is
 *  too long or too deep for the filesystem and no two keys share a file. */
export function blobPlace(root: string, key: string): BlobPlace {
  const hash = createHash("sha256").update(key, "utf8").digest("hex");
  return placeAt(path.join(root, hash.slice(0, 2), hash.slice(2, 4), hash.slice(4)));
}

export function placeAt(base: string): BlobPlace {
  const head = `${base}.head`;
  return { base, head, states: statesIn(head) };
}

/** The states of the head at `head`, which a delete may have moved. */
export const statesIn = (head: string) => path.join(head, STATES);

/** Reads the name of a state's directory; a name this store never gives says nothing. */
export function stateNamed(name: string): State | undefined {
  const what = STATE.exec(name)?.[1];
  return what === undefined ? undefined : { name, what };
}

export const newState = (what: string): State => ({ name: `${what}.${freshName()}`, what });

export const isUnversioned = (what: string) => what.startsWith("v1-");

/** The entity-tag of a blob that is `what`; no blob has none. */
export const tagOf = (what: string) => (what === NONE ? undefined : `"${what}"`);

export const committedFile = (state: string) => path.join(state, COMMITTED);
export const nextDirectory = (state: string) => path.join(state, NEXT);

/** The file holding the content of a blob that is `what`. */
export const contentFile = (place: BlobPlace, what: string) =>
  isUnversioned(what) ? place.base : `${place.base}.${what}`;

/** The mark by which a sweep rules a version out. */
export const abandonedFile = (place: BlobPlace, version: string) =>
  `${contentFile(place, version)}.abandoned`;
