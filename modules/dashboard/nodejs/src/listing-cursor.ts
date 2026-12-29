import { createHash } from "node:crypto";
import { cursorInvalid } from "./dashboard-refusals.js";

/** A listing goes on after the last entry it gave, written opaquely. */
export const cursorOf = (last: string | number): string => Buffer.from(String(last), "utf8").toString("base64url");

function lastOf(cursor: string): string {
  const last = Buffer.from(cursor, "base64url").toString("utf8");
  if (cursorOf(last) !== cursor) throw cursorInvalid();
  return last;
}

/** Where a listing of dashboards goes on: after the last one its caller was given, and after those hidden from them that were judged since. */
export interface ListingPlace {
  /** Absent where none was given yet. */
  readonly after?: string;
  /** The mark of the last one hidden, which says nothing of it to whoever holds the cursor. */
  readonly hidden?: string;
}

/** A dashboard told from every other by what nobody can guess: a digest over what its document holds. */
export const markOf = (...what: readonly (string | number)[]): string => createHash("sha256").update(JSON.stringify(what), "utf8").digest("base64url");

export const cursorAt = ({ after = "", hidden }: ListingPlace): string => cursorOf(hidden === undefined ? after : `${after}.${hidden}`);

const LISTING_PLACE = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})?(?:\.([A-Za-z0-9_-]{43}))?$/;

export function placeAfter(cursor: string | null | undefined): ListingPlace {
  if (cursor == null) return {};
  const read = LISTING_PLACE.exec(lastOf(cursor));
  if (!read?.[0]) throw cursorInvalid();
  const [, after, hidden] = read;
  return { ...(after !== undefined && { after }), ...(hidden !== undefined && { hidden }) };
}

/** The version a listing of versions goes on before. */
export function versionBefore(cursor: string | null | undefined): number | undefined {
  if (cursor == null) return undefined;
  const version = lastOf(cursor);
  if (!/^[1-9][0-9]{0,14}$/.test(version)) throw cursorInvalid();
  return Number(version);
}
