import type { InvokeContext } from "@telorun/sdk";

/**
 * The lookup interfaces behind `Authz.RbacPolicy` (normative: `docs/lookup-contract.md`).
 *
 * A lookup reads and answers an OUTCOME, never a code; a failure of the storage
 * itself is thrown as it arrives and the policy raises it as
 * `ERR_AUTHZ_LOOKUP_UNAVAILABLE`. Every method takes the calling invocation's
 * context last, so a remote call can be cancelled with it. A lookup is
 * recognised by its methods, never by a class, so one may live in another
 * repository.
 */

/** The caller an assignment is looked up for. `issuer` is null for this application's own callers. */
export interface Subject {
  readonly issuer: string | null;
  readonly subject: string;
}

/** What one role grants. */
export interface RoleGrant {
  readonly name: string;
  readonly permissions: readonly string[];
}

/** A role a manifest writes. `description` is null when it has none. */
export interface DeclaredRole {
  readonly name: string;
  readonly permissions: readonly string[];
  readonly description: string | null;
}

/** Where roles are looked up. */
export interface RoleLookup {
  /** The roles of `names` this lookup holds; a name it does not hold is absent. */
  permissionsOfRoles(
    names: readonly string[],
    ctx?: InvokeContext,
  ): Promise<{ outcome: "answered"; roles: readonly RoleGrant[] }>;
  /** Optional. A lookup whose roles are written in a manifest lists every one, so the
   *  policy's roles can be enumerated and a permission outside the policy's refused when
   *  a manifest was not checked. */
  declaredRoles?(): readonly DeclaredRole[];
}

/** Where a caller's assigned roles are looked up. */
export interface AssignmentLookup {
  /** The role names assigned to `subject`, in any order, none repeated. */
  rolesOf(subject: Subject, ctx?: InvokeContext): Promise<{ outcome: "answered"; roles: readonly string[] }>;
}

function hasMethods(value: unknown, names: readonly string[]): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    names.every((name) => typeof (value as Record<string, unknown>)[name] === "function")
  );
}

export function isRoleLookup(value: unknown): value is RoleLookup {
  return hasMethods(value, ["permissionsOfRoles"]);
}

export function isAssignmentLookup(value: unknown): value is AssignmentLookup {
  return hasMethods(value, ["rolesOf"]);
}
