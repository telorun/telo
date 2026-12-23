import { type ResourceContext, type ResourceInstance, durationMs } from "@telorun/sdk";
import { type SessionOptions, resolvePlaywrightHost } from "./host-contract.js";
import { OwnedSession } from "./host-session.js";
import { outcomeUnknown } from "./playwright-error.js";

const DEFAULT_OPEN_TIMEOUT_MS = 120_000;

interface SessionResource extends SessionOptions {
  kind: string;
  metadata: { name: string };
  host: unknown;
  openTimeout?: unknown;
}

/**
 * Playwright.Session — a browser session as long as the resource: opened in `init()`,
 * under an id minted there, and closed by its inverse whatever ends the scope. The
 * runtime may run `init()` again after a failure, which opens another id.
 */
class SessionProvider implements ResourceInstance {
  constructor(private readonly resource: SessionResource) {}

  init(ctx: ResourceContext) {
    return ctx.effect("browser session", async () => {
      const { kind, metadata, viewport, userAgent, locale, timeZone, extraHeaders, replay } = this.resource;
      const host = resolvePlaywrightHost(ctx, this.resource.host, () => `${kind} "${metadata.name}": 'host'`);
      const session = new OwnedSession(ctx, host, { viewport, userAgent, locale, timeZone, extraHeaders, replay });
      await session.openWithin({
        at: ctx.clock.monotonicNow() + (durationMs(this.resource.openTimeout) ?? DEFAULT_OPEN_TIMEOUT_MS),
        overrun: () => outcomeUnknown(session.id, "opening it took longer than openTimeout"),
      });
      await session.closedOnFailure(() => ctx.setStatus({ session: session.id }));
      return { result: undefined, inverse: () => session.close() };
    });
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: SessionResource): Promise<ResourceInstance> {
  return new SessionProvider(resource);
}
