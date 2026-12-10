import { isCelTimestamp, type CelTimestamp, type InvokeContext } from "@telorun/sdk";
import type { RoleLookup } from "./lookup-contract.js";

/**
 * The role store interface (normative: `docs/store-contract.md`).
 *
 * A store stores. Every error code, the permission bound, the cursor envelope and the
 * merge rules are the operations'. A method answers an OUTCOME, never a code; a failure
 * of the storage itself is thrown as it arrives and surfaces as
 * `ERR_AUTHZ_STORE_UNAVAILABLE`. Every method takes the calling invocation's context
 * last. A store is recognised by its methods, never by a class.
 */

/** Who made a change. `issuer` is null for this application's own principals. */
export interface Actor {
  readonly issuer: string | null;
  readonly subject: string;
}

/** A role as a store holds it. Every instant is the store's own clock's. */
export interface StoredRole {
  readonly name: string;
  readonly permissions: readonly string[];
  readonly description: string | null;
  readonly createdAt: CelTimestamp;
  readonly updatedAt: CelTimestamp;
  readonly createdBy: Actor;
  readonly updatedBy: Actor;
}

export interface RoleStore extends RoleLookup {
  /** The names of the catalog the store's `permissions` slot holds. */
  permissionNames(): readonly string[];
  /** One conditional insert: `taken` when the name is already held, nothing written. */
  createRole(
    request: { name: string; permissions: readonly string[]; description: string | null; by: Actor },
    ctx?: InvokeContext,
  ): Promise<{ outcome: "created"; role: StoredRole } | { outcome: "taken" }>;
  getRole(name: string, ctx?: InvokeContext): Promise<{ outcome: "found"; role: StoredRole } | { outcome: "absent" }>;
  /** One conditional update, a merge: an absent `permissions` or `description` is unchanged,
   *  `description: null` clears it. `absent` when no role has the name. */
  updateRole(
    request: { name: string; permissions?: readonly string[]; description?: string | null; by: Actor },
    ctx?: InvokeContext,
  ): Promise<{ outcome: "updated"; role: StoredRole } | { outcome: "absent" }>;
  deleteRole(name: string, ctx?: InvokeContext): Promise<{ outcome: "deleted" } | { outcome: "absent" }>;
  /** Roles in binary name order after the tail `after`; `next` (a tail only the store reads)
   *  only when more exist; `cursorInvalid` for an `after` it cannot read as its own. */
  listRoles(
    request: { limit: number; after?: string },
    ctx?: InvokeContext,
  ): Promise<{ outcome: "page"; roles: readonly StoredRole[]; next?: string } | { outcome: "cursorInvalid" }>;
}

const METHODS = ["permissionNames", "permissionsOfRoles", "createRole", "getRole", "updateRole", "deleteRole", "listRoles"];

export function isRoleStore(value: unknown): value is RoleStore {
  return (
    typeof value === "object" &&
    value !== null &&
    METHODS.every((name) => typeof (value as Record<string, unknown>)[name] === "function")
  );
}

export function isActor(value: unknown): value is Actor {
  if (typeof value !== "object" || value === null) return false;
  const { issuer, subject } = value as Record<string, unknown>;
  return (issuer === null || typeof issuer === "string") && typeof subject === "string";
}

export function isStoredRole(value: unknown): value is StoredRole {
  if (typeof value !== "object" || value === null) return false;
  const role = value as Record<string, unknown>;
  return (
    typeof role.name === "string" &&
    Array.isArray(role.permissions) &&
    role.permissions.every((p) => typeof p === "string") &&
    (role.description === null || typeof role.description === "string") &&
    isCelTimestamp(role.createdAt) &&
    isCelTimestamp(role.updatedAt) &&
    isActor(role.createdBy) &&
    isActor(role.updatedBy)
  );
}
