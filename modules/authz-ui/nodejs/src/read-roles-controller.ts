import { isAdministeredPolicy, isRoleStore, type AdministeredPolicy, type RoleStore } from "@telorun/authz";
import { InvokeError, type InvokeContext, type ResourceContext, type ResourceInstance, type ResourceManifest } from "@telorun/sdk";

const ERR_AUTHZ_ROLE_NOT_FOUND = "ERR_AUTHZ_ROLE_NOT_FOUND";

interface ReadRolesResource extends ResourceManifest {
  policy: unknown;
  store?: unknown;
}

/** The policy's roles as the role routes answer them: permissions in declared order,
 *  `editable` for a role the API's own store decides. */
class ReadRoles implements ResourceInstance {
  constructor(
    private readonly policy: AdministeredPolicy,
    private readonly store: RoleStore | undefined,
  ) {}

  async invoke(inputs: { name?: string }, ctx?: InvokeContext) {
    const declared = this.policy.declaredPermissions().map((permission) => permission.name);
    const all = await this.policy.policyRoles(ctx);
    const wanted = inputs.name === undefined ? all : all.filter((role) => role.name === inputs.name);
    if (inputs.name !== undefined && wanted.length === 0) {
      throw new InvokeError(ERR_AUTHZ_ROLE_NOT_FOUND, `No role lookup of the policy lists a role "${inputs.name}".`);
    }
    return {
      roles: wanted.map((role) => {
        const granted = new Set(role.permissions);
        return {
          name: role.name,
          description: role.description,
          permissions: declared.filter((name) => granted.has(name)),
          editable: this.store !== undefined && role.lookup === this.store,
        };
      }),
    };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: ReadRolesResource, ctx: ResourceContext): Promise<ReadRoles> {
  const describe = `AuthzUi.Api "${resource.metadata.name}"`;
  const policy = ctx.resolveRef(resource.policy, isAdministeredPolicy, () => `${describe}: 'policy'`, "Authz.RbacPolicy");
  const store =
    resource.store === undefined
      ? undefined
      : ctx.resolveRef(resource.store, isRoleStore, () => `${describe}: 'roles'`, "Authz.RoleStore");
  return new ReadRoles(policy, store);
}

export function register(): void {}
