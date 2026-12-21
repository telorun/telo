import { createHash } from "node:crypto";

const CURSOR_VERSION = 1;

/** What a cursor is bound to: one listing's operation and the inputs that select its rows. */
function binding(subject: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(subject)).digest("base64url").slice(0, 16);
}

/** A cursor for `subject`'s listing, holding the position after the last row answered. */
export function encodeCursor(subject: readonly unknown[], tail: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, b: binding(subject), t: tail }), "utf8").toString("base64url");
}

/** The position a cursor of `subject`'s listing holds, or undefined when it is no cursor that listing answered. */
export function decodeCursor(subject: readonly unknown[], cursor: string): Record<string, unknown> | undefined {
  let envelope: unknown;
  try {
    envelope = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    // Text that is not one a listing wrote reads as no cursor; the caller refuses it.
    return undefined;
  }
  if (typeof envelope !== "object" || envelope === null) return undefined;
  const { v, b, t } = envelope as Record<string, unknown>;
  if (v !== CURSOR_VERSION || b !== binding(subject) || typeof t !== "object" || t === null || Array.isArray(t)) return undefined;
  return t as Record<string, unknown>;
}
