import { type HttpClient, isHttpClient } from "@telorun/http-client";
import {
  type OperationName,
  type OperationOutput,
  operationEntry,
  outcomeUnknown,
  type PerformRequest,
  PLAYWRIGHT_HOST_ABI,
  type PlaywrightHost,
  type SessionOptions,
  type TabEntry,
} from "@telorun/playwright";
import { type InvokeContext, type ResourceContext, type ResourceInstance, deriveContext, durationMs } from "@telorun/sdk";
import { sendOverWire } from "./wire-client.js";
import { answerOf, argumentsBody, jsonAnswerOf, jsonBody } from "./wire-encoding.js";

const DEFAULT_TIMEOUT_MS = 120_000;

interface HostResource {
  kind: string;
  metadata: { name: string };
  client: unknown;
  timeout?: unknown;
}

/**
 * PlaywrightClient.Host — the host contract over HTTP: each call is one request to a
 * server of the wire (normative: `playwright-server`'s docs/wire.md), which holds the
 * browsers, their sessions and their journal. Nothing is kept here.
 */
class RemoteHost implements PlaywrightHost, ResourceInstance {
  private readonly timeoutMs: number;

  constructor(
    private readonly resource: HostResource,
    private readonly ctx: ResourceContext,
  ) {
    this.timeoutMs = durationMs(resource.timeout) ?? DEFAULT_TIMEOUT_MS;
  }

  abi(): string {
    return PLAYWRIGHT_HOST_ABI;
  }

  async open({ session, options }: { session: string; options: SessionOptions }, invocation: InvokeContext): Promise<{ tabs: TabEntry[] }> {
    const response = await sendOverWire(
      this.client(),
      { session, method: "PUT", body: jsonBody(options), timeoutMs: this.timeoutMs, once: false },
      invocation,
    );
    const answer = jsonAnswerOf("tabs", response);
    if (!Array.isArray(answer?.tabs)) throw unreadable(session);
    return { tabs: answer.tabs as TabEntry[] };
  }

  /** Runs to its end whatever becomes of the caller, as on a host of this process. */
  async close({ session }: { session: string }, invocation: InvokeContext): Promise<void> {
    invocation.cancellation.throwIfCancelled();
    const source = this.ctx.createCancellationSource();
    try {
      const { status } = await sendOverWire(
        this.client(),
        { session, method: "DELETE", timeoutMs: this.timeoutMs, once: false },
        deriveContext(invocation, { cancellation: source.token }),
      );
      // A page answered in the server's place closed nothing.
      if (status !== 204) throw unreadable(session);
    } finally {
      source.dispose();
    }
  }

  async perform<O extends OperationName>(
    { session, operation, inputs, replay }: PerformRequest<O>,
    invocation: InvokeContext,
  ): Promise<OperationOutput<O>> {
    const entry = operationEntry(operation)!;
    const response = await sendOverWire(
      this.client(),
      {
        session,
        method: "POST",
        operation,
        body: await argumentsBody(entry, inputs, replay),
        timeoutMs: this.timeoutMs + (durationMs(inputs.timeout) ?? 0),
        once: entry.journaled,
      },
      invocation,
    );
    const answer = answerOf(operation, response);
    if (!answer) throw unreadable(session);
    return answer;
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  private client(): HttpClient {
    const { kind, metadata, client } = this.resource;
    return this.ctx.resolveRef(client, isHttpClient, () => `${kind} "${metadata.name}": 'client'`, "Http.Client");
  }
}

function unreadable(session: string): Error {
  return outcomeUnknown(session, "the server's answer is no browser host's");
}

export function register(): void {}

export async function create(resource: HostResource, ctx: ResourceContext): Promise<RemoteHost> {
  return new RemoteHost(resource, ctx);
}
