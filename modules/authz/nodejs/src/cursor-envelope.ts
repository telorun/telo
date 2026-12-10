import { InvokeError, integerInput } from "@telorun/sdk";
import { createHash } from "node:crypto";

export const ERR_AUTHZ_CURSOR_INVALID = "ERR_AUTHZ_CURSOR_INVALID";

const CURSOR_VERSION = 1;
export const DEFAULT_LIMIT = 100;

/**
 * The public cursor: an envelope this module owns around the tail a store returned,
 * bound to the operation, the store's declared name and the listing's filters. A cursor
 * is a position, never a credential; a store re-checks its tail on every call.
 */
export function cursorBinding(parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 16);
}

export function encodeCursor(binding: string, tail: string): string {
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, b: binding, t: tail }), "utf8").toString("base64url");
}

/** The store's tail inside a cursor bound to `binding`, or undefined when it is none such. */
export function decodeCursor(cursor: string, binding: string): string | undefined {
  let envelope: unknown;
  try {
    envelope = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof envelope !== "object" || envelope === null) return undefined;
  const { v, b, t } = envelope as Record<string, unknown>;
  return v === CURSOR_VERSION && b === binding && typeof t === "string" ? t : undefined;
}

export function cursorInvalid(describe: string, what: string): InvokeError {
  return new InvokeError(
    ERR_AUTHZ_CURSOR_INVALID,
    `${describe}: the cursor was not returned by a listing of ${what}, or the store can no longer read it. Start again without a cursor.`,
  );
}

export function pageLimit(value: unknown): number {
  return value === undefined || value === null ? DEFAULT_LIMIT : (integerInput(value) ?? DEFAULT_LIMIT);
}
