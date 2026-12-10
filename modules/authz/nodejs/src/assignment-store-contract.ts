import { isCelTimestamp, type CelTimestamp, type InvokeContext } from "@telorun/sdk";
import type { AssignmentLookup } from "./lookup-contract.js";
import { isActor, type Actor } from "./role-store-contract.js";

/**
 * The assignment store interface (normative: `docs/store-contract.md`): the same
 * conventions as the role store's — outcomes never codes, the invocation context last,
 * recognised by methods.
 */

/** An assignment as a store holds it. */
export interface StoredAssignment {
  readonly issuer: string | null;
  readonly subject: string;
  readonly role: string;
  readonly createdAt: CelTimestamp;
  readonly createdBy: Actor;
}

export interface AssignmentFilter {
  /** Absent: every issuer. Null: this application's own principals. */
  readonly issuer?: string | null;
  /** Only with `issuer`. */
  readonly subject?: string;
  readonly role?: string;
}

export interface AssignmentStore extends AssignmentLookup {
  /** One conditional insert on (issuer, subject, role): `held` when the row exists, nothing written. */
  assign(
    request: { issuer: string | null; subject: string; role: string; by: Actor },
    ctx?: InvokeContext,
  ): Promise<{ outcome: "assigned" } | { outcome: "held" }>;
  /** One conditional delete of the store's own row: `absent` when it holds none. */
  unassign(
    request: { issuer: string | null; subject: string; role: string },
    ctx?: InvokeContext,
  ): Promise<{ outcome: "unassigned" } | { outcome: "absent" }>;
  /** Rows matching `filter` in (issuer, subject, role) order with a null issuer first, after the
   *  tail `after`; `next` (a tail only the store reads) only when more exist; `cursorInvalid` for an
   *  `after` it cannot read as its own. */
  listAssignments(
    request: { filter: AssignmentFilter; limit: number; after?: string },
    ctx?: InvokeContext,
  ): Promise<{ outcome: "page"; assignments: readonly StoredAssignment[]; next?: string } | { outcome: "cursorInvalid" }>;
}

const METHODS = ["rolesOf", "assign", "unassign", "listAssignments"];

export function isAssignmentStore(value: unknown): value is AssignmentStore {
  return (
    typeof value === "object" &&
    value !== null &&
    METHODS.every((name) => typeof (value as Record<string, unknown>)[name] === "function")
  );
}

export function isStoredAssignment(value: unknown): value is StoredAssignment {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    (row.issuer === null || typeof row.issuer === "string") &&
    typeof row.subject === "string" &&
    typeof row.role === "string" &&
    isCelTimestamp(row.createdAt) &&
    isActor(row.createdBy)
  );
}
