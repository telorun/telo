import { InvokeError, RuntimeError, getRefIdentity, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { isAdministeredPolicy, type AdministeredPolicy } from "./effective-permissions.js";
import { ERR_AUTHZ_PERMISSION_UNKNOWN } from "./rbac-policy-controller.js";
import type { Actor } from "./role-store-contract.js";

export const ERR_AUTHZ_ROLE_EXISTS = "ERR_AUTHZ_ROLE_EXISTS";
export const ERR_AUTHZ_ROLE_NOT_FOUND = "ERR_AUTHZ_ROLE_NOT_FOUND";
export const ERR_AUTHZ_PERMISSION_NOT_HELD = "ERR_AUTHZ_PERMISSION_NOT_HELD";
export const ERR_AUTHZ_STORE_OUTSIDE_POLICY = "ERR_AUTHZ_STORE_OUTSIDE_POLICY";

/** The manifest of a role or assignment operation: its `store`, and its `policy` when it is bounded. */
export interface OperationResource {
  kind?: string;
  metadata: { name: string; module?: string };
  store?: unknown;
  policy?: unknown;
}

export function describeOperation(kind: string, resource: OperationResource): string {
  return `${kind} "${resource.metadata.name}"`;
}

export function resolvePolicy(resource: OperationResource, ctx: ResourceContext, describe: string): AdministeredPolicy {
  return ctx.resolveRef(resource.policy, isAdministeredPolicy, () => `${describe}: 'policy'`, "Authz.RbacPolicy");
}

/**
 * Twin of `AUTHZ_STORE_OUTSIDE_POLICY`, at creation: a write bounded against a policy
 * that never reads its store would check the wrong caller's permissions.
 */
export function assertStoreInPolicy(
  describe: string,
  store: object,
  lookups: readonly object[],
  slot: "roles" | "assignments",
): void {
  if (lookups.includes(store)) return;
  throw new RuntimeError(
    ERR_AUTHZ_STORE_OUTSIDE_POLICY,
    `${describe}: its 'store' is not one of the '${slot}' of its 'policy', so the write would be bounded against a policy that never reads it. List the store in the policy's '${slot}'.`,
  );
}

/** The name a store was declared under, as a cursor is bound to it; required. */
export function boundStoreName(store: object, describe: string): string {
  const name = getRefIdentity(store)?.name;
  if (!name) {
    throw new Error(
      `${describe}: 'store' holds an instance with no declared name, so a cursor cannot be bound to it. Declare the resource and reference it.`,
    );
  }
  return name;
}

export function sortedUnique(names: readonly string[]): string[] {
  return [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Refuses the names a catalog does not declare, before anything is written. */
export function refuseUnknownPermissions(describe: string, catalog: readonly string[], permissions: readonly string[]): void {
  const known = new Set(catalog);
  const unknown = permissions.filter((p) => !known.has(p));
  if (unknown.length === 0) return;
  throw new InvokeError(
    ERR_AUTHZ_PERMISSION_UNKNOWN,
    `${describe}: ${unknown.map((p) => `"${p}"`).join(", ")} ${unknown.length === 1 ? "is" : "are"} not among the store's 'permissions'. Nothing was written.`,
    { permissions: unknown },
  );
}

/** The permissions among `needed` that `by` does not hold under `policy`, computed as
 *  `GetEffectivePermissions` computes them. */
async function lackedBy(
  policy: AdministeredPolicy,
  by: Actor,
  needed: readonly string[],
  ctx?: InvokeContext,
): Promise<string[]> {
  if (needed.length === 0) return [];
  const held = new Set((await policy.effectiveOf({ issuer: by.issuer ?? null, subject: by.subject }, ctx)).permissions);
  return sortedUnique(needed.filter((p) => !held.has(p)));
}

/**
 * The bound on delegation: refuses unless every permission the write grants is among
 * `by`'s effective permissions under `policy`. Names what `by` lacks.
 */
export async function refuseBeyondHeld(
  describe: string,
  policy: AdministeredPolicy,
  by: Actor,
  granted: readonly string[],
  ctx?: InvokeContext,
): Promise<void> {
  const lacking = await lackedBy(policy, by, granted, ctx);
  if (lacking.length === 0) return;
  throw new InvokeError(
    ERR_AUTHZ_PERMISSION_NOT_HELD,
    `${describe}: the caller does not hold ${lacking.map((p) => `"${p}"`).join(", ")}, so cannot grant ${lacking.length === 1 ? "it" : "them"}. Nothing was written.`,
    { permissions: lacking },
  );
}

/**
 * The same bound on changing or taking away a role: refuses unless `by` holds every
 * permission of `role` the write touches.
 */
export async function refuseBeyondRole(
  policy: AdministeredPolicy,
  by: Actor,
  role: string,
  permissions: readonly string[],
  ctx?: InvokeContext,
): Promise<void> {
  const lacking = await lackedBy(policy, by, permissions, ctx);
  if (lacking.length === 0) return;
  throw new InvokeError(
    ERR_AUTHZ_PERMISSION_NOT_HELD,
    `${by.subject} does not hold a permission of the role '${role}': ${lacking.join(", ")}`,
    { permissions: lacking },
  );
}

export function actorOf(by: Actor): Actor {
  return { issuer: by.issuer ?? null, subject: by.subject };
}
