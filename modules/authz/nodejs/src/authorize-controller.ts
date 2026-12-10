import {
  InvokeError,
  resolveInvocableDispatcher,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type ResourceManifest,
} from "@telorun/sdk";

export const ERR_AUTHZ_DENIED = "ERR_AUTHZ_DENIED";

interface AuthorizeResource extends ResourceManifest {
  policy: unknown;
}

/** Authz.Authorize — asks a policy from inside a handler; a denial throws. */
class Authorize implements ResourceInstance {
  constructor(
    private readonly describe: string,
    private readonly dispatch: (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>,
  ) {}

  async invoke(inputs: Record<string, unknown>, invokeCtx?: InvokeContext): Promise<void> {
    const decision = (await this.dispatch(inputs, invokeCtx)) as
      | { allow?: unknown; reason?: unknown; requiredScopes?: unknown }
      | undefined;
    if (decision?.allow === true) return;
    const reason = typeof decision?.reason === "string" ? decision.reason : undefined;
    const requiredScopes = Array.isArray(decision?.requiredScopes) ? decision.requiredScopes : undefined;
    throw new InvokeError(
      ERR_AUTHZ_DENIED,
      `${this.describe}: denied${reason !== undefined ? `: ${reason}` : ""}`,
      {
        ...(reason !== undefined ? { reason } : {}),
        ...(requiredScopes !== undefined ? { requiredScopes } : {}),
      },
    );
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: AuthorizeResource, ctx: ResourceContext): Promise<Authorize> {
  const describe = `Authz.Authorize "${resource.metadata.name}"`;
  return new Authorize(describe, resolveInvocableDispatcher(resource.policy, ctx, () => describe));
}

export function register(): void {}
