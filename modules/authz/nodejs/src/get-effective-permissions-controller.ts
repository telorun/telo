import type { InvokeContext, ResourceContext, ResourceInstance, ResourceManifest } from "@telorun/sdk";
import { isEffectiveReader } from "./effective-permissions.js";

interface GetEffectivePermissionsResource extends ResourceManifest {
  policy: unknown;
}

/** Authz.GetEffectivePermissions — what a caller holds, by the policy's own resolution. */
class GetEffectivePermissions implements ResourceInstance {
  constructor(private readonly policy: ReturnType<typeof resolvePolicy>) {}

  async invoke(inputs: { issuer: string | null; subject: string }, invokeCtx?: InvokeContext) {
    const { roles, permissions } = await this.policy.effectiveOf(
      { issuer: inputs.issuer, subject: inputs.subject },
      invokeCtx,
    );
    return { roles: [...roles], permissions: [...permissions] };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

function resolvePolicy(resource: GetEffectivePermissionsResource, ctx: ResourceContext) {
  return ctx.resolveRef(
    resource.policy,
    isEffectiveReader,
    () => `Authz.GetEffectivePermissions "${resource.metadata.name}": 'policy'`,
    "Authz.RbacPolicy",
  );
}

export async function create(resource: GetEffectivePermissionsResource, ctx: ResourceContext): Promise<GetEffectivePermissions> {
  return new GetEffectivePermissions(resolvePolicy(resource, ctx));
}

export function register(): void {}
