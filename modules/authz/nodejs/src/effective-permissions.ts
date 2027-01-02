import type { InvokeContext } from "@telorun/sdk";
import { callLookup, lookupInconsistent } from "./lookup-failure.js";
import type { AssignmentLookup, RoleGrant, RoleLookup, Subject } from "./lookup-contract.js";
import type { DeclaredPermission } from "./permission-catalog.js";
import type { PolicyRole } from "./role-listing.js";

/** What a caller holds: the assigned roles some role lookup holds, and the permissions they grant. */
export interface EffectiveSet {
  /** In name order. */
  readonly roles: readonly string[];
  /** In name order. */
  readonly permissions: readonly string[];
}

/** What an `Authz.RbacPolicy` instance answers: a decision's own resolution, for any caller. */
export interface EffectiveReader {
  effectiveOf(subject: Subject, ctx?: InvokeContext): Promise<EffectiveSet>;
}

export function isEffectiveReader(value: unknown): value is EffectiveReader {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>).effectiveOf === "function"
  );
}

export interface EffectiveSources {
  readonly describe: string;
  readonly catalog: ReadonlySet<string>;
  readonly roles: readonly RoleLookup[];
  readonly assignments: readonly AssignmentLookup[];
}

/** What an `Authz.RbacPolicy` instance answers to a bounded write: its wiring, read through its own resolution. */
export interface AdministeredPolicy extends EffectiveReader {
  /** The role lookups the policy reads, in order. */
  roleLookups(): readonly RoleLookup[];
  /** The assignment lookups the policy reads. */
  assignmentLookups(): readonly AssignmentLookup[];
  /** The permissions `role` grants under the policy (inside its catalog, in name order),
   *  or null when no role lookup holds it. */
  grantsOf(role: string, ctx?: InvokeContext): Promise<readonly string[] | null>;
  /** Those of `permissions` the policy declares, in name order, none repeated. */
  withinCatalog(permissions: Iterable<string>): readonly string[];
  /** The permissions the policy declares, in declared order, each with its description. */
  declaredPermissions(): readonly DeclaredPermission[];
  /** Every role the policy's lookups can enumerate, declared and stored: lookup by lookup
   *  in the policy's order, a name once, as the policy resolves it. */
  policyRoles(ctx?: InvokeContext): Promise<readonly PolicyRole[]>;
}

export function isAdministeredPolicy(value: unknown): value is AdministeredPolicy {
  return (
    isEffectiveReader(value) &&
    ["roleLookups", "assignmentLookups", "grantsOf", "withinCatalog", "policyRoles", "declaredPermissions"].every(
      (name) => typeof (value as unknown as Record<string, unknown>)[name] === "function",
    )
  );
}

function isRoleGrant(value: unknown): value is RoleGrant {
  const grant = value as Partial<RoleGrant> | null;
  return (
    typeof grant === "object" &&
    grant !== null &&
    typeof grant.name === "string" &&
    Array.isArray(grant.permissions) &&
    grant.permissions.every((p) => typeof p === "string")
  );
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Those of `permissions` the catalog declares, in name order, none repeated. */
export function permissionsWithin(catalog: ReadonlySet<string>, permissions: Iterable<string>): string[] {
  return [...new Set(permissions)].filter((p) => catalog.has(p)).sort(byName);
}

/**
 * The one resolution of a caller's effective set; the policy's decision and every
 * answer about a caller go through it, so they cannot disagree. Nothing is cached.
 *
 * Every assignment lookup is read. The assigned names are then resolved per name:
 * role lookups are asked in order, each once for the names still unresolved and
 * none once every name is resolved, and the first that holds a name decides it.
 * The permissions are the union of the resolved roles' grants within the catalog.
 */
export async function resolveEffective(
  sources: EffectiveSources,
  subject: Subject,
  ctx?: InvokeContext,
): Promise<EffectiveSet> {
  const assigned = new Set<string>();
  for (const lookup of sources.assignments) {
    const answer = await callLookup(sources.describe, () => lookup.rolesOf(subject, ctx));
    if (answer?.outcome !== "answered" || !Array.isArray(answer.roles) || !answer.roles.every((r) => typeof r === "string")) {
      throw lookupInconsistent(sources.describe, answer);
    }
    for (const role of answer.roles) assigned.add(role);
  }

  const held = await resolveRoleGrants(sources, assigned, ctx);

  return {
    roles: [...held.keys()].sort(byName),
    permissions: permissionsWithin(sources.catalog, [...held.values()].flat()),
  };
}

/**
 * Resolves role names per name: role lookups are asked in order, each once for the
 * names still unresolved and none once every name is resolved; the first that holds a
 * name decides it. A name no lookup holds is absent from the answer.
 */
export async function resolveRoleGrants(
  sources: EffectiveSources,
  names: Iterable<string>,
  ctx?: InvokeContext,
): Promise<Map<string, readonly string[]>> {
  const unresolved = new Set(names);
  const held = new Map<string, readonly string[]>();
  for (const lookup of sources.roles) {
    if (unresolved.size === 0) break;
    const asked = [...unresolved];
    const answer = await callLookup(sources.describe, () => lookup.permissionsOfRoles(asked, ctx));
    if (answer?.outcome !== "answered" || !Array.isArray(answer.roles) || !answer.roles.every(isRoleGrant)) {
      throw lookupInconsistent(sources.describe, answer);
    }
    for (const grant of answer.roles) {
      // A name nobody asked for grants nothing.
      if (!unresolved.has(grant.name)) continue;
      unresolved.delete(grant.name);
      held.set(grant.name, grant.permissions);
    }
  }
  return held;
}

/** The permissions one role grants under the sources' catalog; null when no lookup holds it. */
export async function resolveRoleGrantsWithinCatalog(
  sources: EffectiveSources,
  role: string,
  ctx?: InvokeContext,
): Promise<readonly string[] | null> {
  const granted = (await resolveRoleGrants(sources, [role], ctx)).get(role);
  return granted === undefined ? null : permissionsWithin(sources.catalog, granted);
}
