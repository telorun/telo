import { RuntimeError, type InvokeContext, type ResourceContext, type ResourceInstance, type ResourceManifest } from "@telorun/sdk";
import { permissionsWithin, resolveEffective, resolveRoleGrantsWithinCatalog, type AdministeredPolicy, type EffectiveSet, type EffectiveSources } from "./effective-permissions.js";
import { isAssignmentLookup, isRoleLookup, type AssignmentLookup, type RoleLookup, type Subject } from "./lookup-contract.js";
import { isPermissionCatalog, type DeclaredPermission } from "./permission-catalog.js";
import { listPolicyRoles, type PolicyRole } from "./role-listing.js";

export const ERR_AUTHZ_PERMISSION_UNKNOWN = "ERR_AUTHZ_PERMISSION_UNKNOWN";

interface RbacPolicyResource extends ResourceManifest {
  permissions: unknown;
  roles: unknown[];
  assignments: unknown[];
}

interface PolicyInputs {
  principal: { issuer: string | null; subject: string } | null;
  action: string;
}

/**
 * Authz.RbacPolicy — allows an action that is one of the caller's effective
 * permissions. The principal's own `roles` and `permissions` are never read: they
 * are strings in the namespace of whoever asserted them.
 */
class RbacPolicy implements ResourceInstance, AdministeredPolicy {
  constructor(
    private readonly sources: EffectiveSources,
    private readonly declared: readonly DeclaredPermission[],
  ) {}

  async invoke(inputs: PolicyInputs, invokeCtx?: InvokeContext) {
    const { principal, action } = inputs;
    if (principal === null || principal === undefined) return { allow: false, reason: "anonymous" };
    const effective = await this.effectiveOf({ issuer: principal.issuer ?? null, subject: principal.subject }, invokeCtx);
    if (effective.permissions.includes(action)) return { allow: true };
    return { allow: false, reason: `permission ${JSON.stringify(action)} not held` };
  }

  effectiveOf(subject: Subject, ctx?: InvokeContext): Promise<EffectiveSet> {
    return resolveEffective(this.sources, subject, ctx);
  }

  roleLookups(): readonly RoleLookup[] {
    return this.sources.roles;
  }

  assignmentLookups(): readonly AssignmentLookup[] {
    return this.sources.assignments;
  }

  grantsOf(role: string, ctx?: InvokeContext): Promise<readonly string[] | null> {
    return resolveRoleGrantsWithinCatalog(this.sources, role, ctx);
  }

  withinCatalog(permissions: Iterable<string>): readonly string[] {
    return permissionsWithin(this.sources.catalog, permissions);
  }

  declaredPermissions(): readonly DeclaredPermission[] {
    return this.declared;
  }

  policyRoles(ctx?: InvokeContext): Promise<readonly PolicyRole[]> {
    return listPolicyRoles(this.sources, ctx);
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

// ERR_AUTHZ_PERMISSION_UNKNOWN is the creation-time twin of AUTHZ_PERMISSION_UNKNOWN,
// for a manifest that was not checked.
export async function create(resource: RbacPolicyResource, ctx: ResourceContext): Promise<RbacPolicy> {
  const describe = `Authz.RbacPolicy "${resource.metadata.name}"`;
  const catalog = ctx.resolveRef(resource.permissions, isPermissionCatalog, () => `${describe}: 'permissions'`, "Authz.Permissions");
  const permissions = new Set(catalog.permissionNames());
  const roles = resource.roles.map((ref, index) =>
    ctx.resolveRef(ref, isRoleLookup, () => `${describe}: 'roles[${index}]'`, "Authz.RoleLookup"),
  );
  const assignments = resource.assignments.map((ref, index) =>
    ctx.resolveRef(ref, isAssignmentLookup, () => `${describe}: 'assignments[${index}]'`, "Authz.AssignmentLookup"),
  );
  for (const lookup of roles) {
    for (const role of lookup.declaredRoles?.() ?? []) {
      for (const permission of role.permissions) {
        if (!permissions.has(permission)) {
          throw new RuntimeError(
            ERR_AUTHZ_PERMISSION_UNKNOWN,
            `${describe}: role "${role.name}" grants "${permission}", which its 'permissions' do not declare.`,
          );
        }
      }
    }
  }
  const declared = catalog.declaredPermissions?.() ?? [...permissions].map((name) => ({ name, description: null }));
  return new RbacPolicy({ describe, catalog: permissions, roles, assignments }, declared);
}

export function register(): void {}
