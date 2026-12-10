import type { InvokeContext, ResourceContext, ResourceInstance, ResourceManifest } from "@telorun/sdk";
import { isEffectiveReader, type EffectiveReader } from "./effective-permissions.js";

interface Rule {
  when: unknown;
  allow?: boolean;
  reason?: string;
  requiredScopes?: string[];
}

interface CelPolicyResource extends ResourceManifest {
  rbac?: unknown;
  rules: Rule[];
}

interface PolicyInputs {
  principal: { issuer: string | null; subject: string } | null;
  action: string;
  resource: unknown;
  context: Record<string, unknown>;
}

export function register(): void {}

export async function create(
  resource: CelPolicyResource,
  ctx: ResourceContext,
): Promise<ResourceInstance> {
  const rbac: EffectiveReader | undefined =
    resource.rbac === undefined || resource.rbac === null
      ? undefined
      : ctx.resolveRef(
          resource.rbac,
          isEffectiveReader,
          () => `Authz.CelPolicy "${resource.metadata.name}": 'rbac'`,
          "Authz.RbacPolicy",
        );
  return {
    async invoke(inputs: Record<string, any>, invokeCtx?: InvokeContext) {
      const { principal, action, resource: target, context } = inputs as PolicyInputs;
      const bindings: Record<string, unknown> = { principal, action, resource: target, context };
      if (rbac) {
        // Read once per decision, whichever rules read it.
        bindings.effective =
          principal === null
            ? { roles: [], permissions: [] }
            : await rbac.effectiveOf({ issuer: principal.issuer ?? null, subject: principal.subject }, invokeCtx);
      }
      for (const rule of resource.rules) {
        if (ctx.expandValue(rule.when, bindings) !== true) continue;
        return {
          allow: rule.allow ?? true,
          ...(rule.reason !== undefined ? { reason: rule.reason } : {}),
          ...(rule.requiredScopes !== undefined ? { requiredScopes: rule.requiredScopes } : {}),
        };
      }
      return { allow: false, reason: "no rule matched" };
    },
    snapshot() {
      return {};
    },
  };
}
