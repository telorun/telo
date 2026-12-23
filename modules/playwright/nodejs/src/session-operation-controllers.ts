import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { type PlaywrightHost, type SessionOptions, resolvePlaywrightHost } from "./host-contract.js";
import { OwnedSession, answeredTabs } from "./host-session.js";

export interface SessionOperationResource {
  kind: string;
  metadata: { name: string };
  host: unknown;
}

export abstract class SessionOperation implements ResourceInstance {
  constructor(
    private readonly resource: SessionOperationResource,
    protected readonly ctx: ResourceContext,
  ) {}

  protected host(): PlaywrightHost {
    const { kind, metadata, host } = this.resource;
    return resolvePlaywrightHost(this.ctx, host, () => `${kind} "${metadata.name}": 'host'`);
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

/** Playwright.OpenSession — asks once: whoever retries it opens another id. */
class OpenSessionOperation extends SessionOperation {
  async invoke(options: SessionOptions, invocation: InvokeContext): Promise<Record<string, unknown>> {
    const session = new OwnedSession(this.ctx, this.host(), options);
    const tabs = await session.openOnce(invocation);
    return session.closedOnFailure(() => ({ session: session.id, tabs: answeredTabs(tabs) }), invocation.cancellation);
  }
}

class CloseSessionOperation extends SessionOperation {
  async invoke({ session }: { session: string }, invocation: InvokeContext): Promise<{ session: string }> {
    await this.host().close({ session }, invocation);
    return { session };
  }
}

export const OpenSession = {
  register(): void {},
  async create(resource: SessionOperationResource, ctx: ResourceContext): Promise<ResourceInstance> {
    return new OpenSessionOperation(resource, ctx);
  },
};

export const CloseSession = {
  register(): void {},
  async create(resource: SessionOperationResource, ctx: ResourceContext): Promise<ResourceInstance> {
    return new CloseSessionOperation(resource, ctx);
  },
};
