import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import type { AdministeredPolicy } from "./effective-permissions.js";
import type { Actor } from "./role-store-contract.js";
import { actorOf, describeOperation, resolvePolicy, type OperationResource } from "./store-operation.js";

/** Authz.ListAssignableRoles — the roles `Authz.Assign` would let an actor give under the policy. */
class ListAssignableRoles implements ResourceInstance {
  constructor(private readonly policy: AdministeredPolicy) {}

  async invoke(inputs: { by: Actor }, invokeCtx?: InvokeContext) {
    const by = actorOf(inputs.by);
    const held = new Set((await this.policy.effectiveOf({ issuer: by.issuer, subject: by.subject }, invokeCtx)).permissions);
    const roles = await this.policy.policyRoles(invokeCtx);
    return {
      roles: roles
        .filter((role) => role.permissions.every((p) => held.has(p)))
        .map(({ name, description }) => ({ name, description })),
    };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: OperationResource, ctx: ResourceContext): Promise<ListAssignableRoles> {
  const describe = describeOperation("Authz.ListAssignableRoles", resource);
  return new ListAssignableRoles(resolvePolicy(resource, ctx, describe));
}
