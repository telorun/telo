const CURSOR_VERSION = 2;

/** What a cursor was issued for: the filters and the order of its listing. */
export type Listing = readonly (string | boolean | null)[];

// The public cursor: an envelope this module owns around the tail a store
// returned, bound to the listing it continues. A cursor is a position, never a
// credential; a store re-checks its tail on every call.
export function encodeCursor(listing: Listing, tail: string): string {
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, q: listing, t: tail }), "utf8").toString("base64url");
}

/** The tail inside a cursor, or undefined for one not issued for this listing. */
export function cursorTail(listing: Listing, cursor: string): string | undefined {
  let envelope: unknown;
  try {
    envelope = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof envelope !== "object" || envelope === null) return undefined;
  const { v, q, t } = envelope as Record<string, unknown>;
  return v === CURSOR_VERSION && typeof t === "string" && JSON.stringify(q) === JSON.stringify(listing)
    ? t
    : undefined;
}
