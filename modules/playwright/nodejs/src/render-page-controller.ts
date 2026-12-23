import { type InvokeContext, type ResourceContext, type ResourceInstance, type UrlValue, celDurationFromNanos, durationMs } from "@telorun/sdk";
import type { PlaywrightHost } from "./host-contract.js";
import { type Deadline, OwnedSession, answeredUrl, bounded } from "./host-session.js";
import type { OperationInputs, OperationName, OperationOutput } from "./operation-contract.js";
import { operationFailed, responseMissing } from "./playwright-error.js";
import { SessionOperation, type SessionOperationResource } from "./session-operation-controllers.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const NANOS_PER_MILLISECOND = 1_000_000;

interface RenderInputs {
  url: UrlValue | string;
  userAgent?: string;
  timeout?: unknown;
  maxBytes?: number | bigint;
}

/** One page rendered in a session of its own, never journaled, against one deadline. */
class PageRendering {
  private readonly session: OwnedSession;
  private readonly at: number;
  private tab: string | null = null;

  constructor(
    private readonly ctx: ResourceContext,
    private readonly host: PlaywrightHost,
    private readonly inputs: RenderInputs,
    private readonly invocation: InvokeContext,
  ) {
    this.at = ctx.clock.monotonicNow() + (durationMs(inputs.timeout) ?? DEFAULT_TIMEOUT_MS);
    this.session = new OwnedSession(ctx, host, { userAgent: inputs.userAgent, replay: false });
  }

  async run(): Promise<Record<string, unknown>> {
    const { url, maxBytes } = this.inputs;
    const { cancellation } = this.invocation;
    const tabs = await this.session.openWithin(this.deadline("open-session"), cancellation);
    this.tab = tabs[0]?.tab ?? null;
    try {
      await this.perform("navigate", { url });
      const content = await this.perform("get-content", maxBytes === undefined ? {} : { maxBytes });
      if (!content.response) throw responseMissing(content.url);
      const { url: loadedFrom, status, headers } = content.response;
      return { url: answeredUrl(loadedFrom), baseUrl: answeredUrl(content.url), status, headers, html: content.html };
    } finally {
      await this.session.closeQuietly(cancellation);
    }
  }

  /** The host is told the time that is left, and held to it whether it keeps to it or not. */
  private perform<O extends OperationName>(operation: O, inputs: OperationInputs<O>): Promise<OperationOutput<O>> {
    const deadline = this.deadline(operation);
    return bounded(
      this.ctx,
      deadline,
      (invocation) => {
        const left = Math.ceil((this.at - this.ctx.clock.monotonicNow()) * NANOS_PER_MILLISECOND);
        const timeout = celDurationFromNanos(BigInt(left));
        return this.host.perform({ session: this.session.id, operation, inputs: { ...inputs, timeout }, replay: false }, invocation);
      },
      this.invocation.cancellation,
    );
  }

  private deadline(operation: OperationName | "open-session"): Deadline {
    return {
      at: this.at,
      overrun: () =>
        operationFailed({ session: this.session.id, tab: this.tab, operation }, "timeout", "The page was not rendered within `timeout`."),
    };
  }
}

/** Playwright.RenderPage */
class RenderPageOperation extends SessionOperation {
  invoke(inputs: RenderInputs, invocation: InvokeContext): Promise<Record<string, unknown>> {
    return new PageRendering(this.ctx, this.host(), inputs, invocation).run();
  }
}

export function register(): void {}

export async function create(resource: SessionOperationResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new RenderPageOperation(resource, ctx);
}
