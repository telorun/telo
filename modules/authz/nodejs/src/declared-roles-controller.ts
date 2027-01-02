import type { ResourceInstance } from "@telorun/sdk";
import type { DeclaredRole, RoleGrant, RoleLookup } from "./lookup-contract.js";

interface DeclaredRolesResource {
  roles: Record<string, { permissions: string[]; description?: string }>;
}

/** Authz.DeclaredRoles — roles written in the manifest. Holds exactly the names it declares. */
class DeclaredRoles implements ResourceInstance, RoleLookup {
  constructor(
    private readonly roles: ReadonlyMap<string, readonly string[]>,
    private readonly declared: DeclaredRolesResource["roles"],
  ) {}

  async permissionsOfRoles(names: readonly string[]): Promise<{ outcome: "answered"; roles: readonly RoleGrant[] }> {
    const roles: RoleGrant[] = [];
    for (const name of names) {
      const permissions = this.roles.get(name);
      if (permissions !== undefined) roles.push({ name, permissions });
    }
    return { outcome: "answered", roles };
  }

  declaredRoles(): readonly DeclaredRole[] {
    return [...this.roles].map(([name, permissions]) => ({
      name,
      permissions,
      description: this.declared[name]?.description ?? null,
    }));
  }

  snapshot(): Record<string, unknown> {
    return { roles: this.declared };
  }
}

export async function create(resource: DeclaredRolesResource): Promise<DeclaredRoles> {
  return new DeclaredRoles(
    new Map(Object.entries(resource.roles).map(([name, role]) => [name, [...role.permissions]])),
    resource.roles,
  );
}

export function register(): void {}
