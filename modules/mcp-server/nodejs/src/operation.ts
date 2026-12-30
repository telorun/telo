/**
 * One JSON-RPC request as a piece of work: what it is called, how a failure answering it
 * is classified, and the watch on a transport's messages both transports put on it.
 */
import type { Transport, TransportSendOptions } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage, RequestId } from "@modelcontextprotocol/sdk/types.js";
import { InvokeError, outcomeOf } from "@telorun/sdk";

import type { Bundles } from "./registry.js";

/** What a request was answered with as a failure. */
export interface McpFailure {
  readonly error: unknown;
  /** The server had a deliberate answer for it: an unknown name, invalid params, a
   *  `catches:` entry, a tool's own `isError`. */
  readonly claimed: boolean;
  /** The tool answered `isError: true`, so nothing was thrown. */
  readonly toolError?: boolean;
}

/** Whether nothing had a deliberate answer: the one reading both transports share. A
 *  cancellation and a suspension are no crash. */
export function isUnclaimed({ error, claimed }: McpFailure): boolean {
  const outcome = outcomeOf(error);
  return !claimed && (outcome === "failed" || outcome === "rejected");
}

/** How a handler of the server reports on the request it is serving. */
export interface ServedRequest {
  /** The handler ran to its answer: a failure after this is the server's. */
  answered(): void;
  failed(failure: McpFailure): void;
}

export interface RequestObserver {
  /** The request `id` names as its handler starts; a later one may reuse the id. */
  serving(id: RequestId): ServedRequest;
}

/** The names a server answers to. */
export interface McpSurface {
  readonly methods: ReadonlySet<string>;
  readonly tools: ReadonlySet<string>;
  readonly prompts: ReadonlySet<string>;
}

export function surfaceOf({ tools, resources, prompts }: Bundles): McpSurface {
  return {
    methods: new Set([
      "initialize",
      "ping",
      "tools/list",
      "tools/call",
      ...(resources.length > 0 ? ["resources/list", "resources/templates/list", "resources/read"] : []),
      ...(prompts.length > 0 ? ["prompts/list", "prompts/get"] : []),
    ]),
    tools: new Set(tools.flatMap((bundle) => bundle.matchers)),
    prompts: new Set(prompts.flatMap((bundle) => bundle.matchers)),
  };
}

/** A request's span name and attributes: the method, plus the tool or prompt it names
 *  when that matches a declared entry. */
export function describeRequest(
  surface: McpSurface,
  method: string,
  params: unknown,
): { label: string; attributes: Record<string, unknown> } {
  const name = (params as { name?: unknown } | undefined)?.name;
  const declared = (names: ReadonlySet<string>) =>
    typeof name === "string" && names.has(name) ? name : undefined;
  const tool = method === "tools/call" ? declared(surface.tools) : undefined;
  const prompt = method === "prompts/get" ? declared(surface.prompts) : undefined;
  const matched = tool ?? prompt;
  return {
    label: matched === undefined ? method : `${method} ${matched}`,
    attributes: {
      ...(surface.methods.has(method) ? { "mcp.method.name": method } : {}),
      ...(tool === undefined ? {} : { "gen_ai.tool.name": tool }),
      ...(prompt === undefined ? {} : { "gen_ai.prompt.name": prompt }),
    },
  };
}

/** The failure an error response the server's own handlers did not record stands for: an
 *  unknown method or invalid params when no handler ran, else the server's own fault. */
export function responseFailure(
  error: { code: number; message: string },
  answered: boolean,
): McpFailure {
  return { error: new InvokeError(String(error.code), error.message), claimed: !answered };
}

/**
 * A transport whose messages are watched: `receive` sees each one before the server does,
 * in order, and `sent` each one as it is handed to the wire.
 */
export class ObservedTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: Transport["onmessage"];
  private inbox: Promise<void> = Promise.resolve();

  constructor(
    private readonly inner: Transport,
    private readonly watch: {
      receive?(message: JSONRPCMessage): Promise<JSONRPCMessage | undefined | void>;
      sent(message: JSONRPCMessage): void;
      closed?(): void;
    },
  ) {}

  async start(): Promise<void> {
    this.inner.onmessage = (message, extra) => {
      if (!this.watch.receive) {
        this.onmessage?.(message, extra);
        return;
      }
      this.inbox = this.inbox
        .then(() => this.watch.receive!(message))
        .then((first) => first && this.onmessage?.(first, extra))
        .then(() => this.onmessage?.(message, extra))
        .catch((error: unknown) => this.onerror?.(error as Error));
    };
    this.inner.onclose = () => {
      this.watch.closed?.();
      this.onclose?.();
    };
    this.inner.onerror = (error) => this.onerror?.(error);
    await this.inner.start();
  }

  send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    this.watch.sent(message);
    return this.inner.send(message, options);
  }

  close(): Promise<void> {
    return this.inner.close();
  }

  get sessionId(): string | undefined {
    return this.inner.sessionId;
  }

  setProtocolVersion(version: string): void {
    this.inner.setProtocolVersion?.(version);
  }
}

/** The error member of a JSON-RPC response, and the id it answers. */
export function responseOf(
  message: JSONRPCMessage,
): { id: RequestId; error?: { code: number; message: string } } | undefined {
  const { id, method, error } = message as {
    id?: RequestId;
    method?: string;
    error?: { code: number; message: string };
  };
  if (method !== undefined || id === undefined) return undefined;
  return { id, ...(error === undefined ? {} : { error }) };
}
