import type { JSONRPCMessage, RequestId } from "@modelcontextprotocol/sdk/types.js";
import {
  outcomeOf,
  SEVERITY,
  type CancellationSource,
  type InvokeContext,
  type OpenUnit,
  type ResourceContext,
  type SpanOutcome,
} from "@telorun/sdk";

import {
  cancelledRequestOf,
  describeRequest,
  isUnclaimed,
  requestIdOf,
  responseFailure,
  responseOf,
  type McpFailure,
  type McpSurface,
  type RequestObserver,
  type ServedRequest,
} from "./operation.js";

interface Pending {
  readonly unit: OpenUnit;
  readonly cancellation: CancellationSource;
  failure?: McpFailure;
  answered?: boolean;
}

/** Why a request ended unanswered, and at what level its record says so. */
export interface Ending {
  readonly reason: string;
  readonly severity: number;
}

const CANCELLED: Ending = { reason: "mcp request cancelled", severity: SEVERITY.debug };
const ID_REUSED: Ending = { reason: "mcp request id reused", severity: SEVERITY.debug };

/**
 * The stdio server's units of work, one per JSON-RPC request (a notification is none):
 * opened when the request is read, settled with its `mcp.server.operation` record when
 * its response is handed to the transport, or when the request is cancelled or the
 * connection closes, one still being opened then included.
 */
export class StdioOperations implements RequestObserver {
  private readonly pending = new Map<RequestId, Pending>();
  private ending?: Ending;

  constructor(
    private readonly ref: { kind: string; name: string },
    private readonly surface: McpSurface,
    private readonly ctx: ResourceContext,
  ) {}

  /** Answers what the server is handed before `message`: the end of an earlier request
   *  whose id it reuses, so that one's late answer is never sent. */
  async receive(message: JSONRPCMessage): Promise<JSONRPCMessage | undefined> {
    const cancelled = cancelledRequestOf(message);
    if (cancelled !== undefined) this.stop(cancelled, CANCELLED);
    const id = requestIdOf(message);
    if (id === undefined) return undefined;
    const { method, params } = message as { method: string; params?: unknown };
    const cancellation = this.ctx.createCancellationSource();
    const { label, attributes } = describeRequest(this.surface, method, params);
    try {
      const unit = await this.ctx.openUnit({ ref: this.ref, label, attributes, cancellation });
      // A client reusing an id still in flight gives up on the earlier request.
      const reused = this.pending.has(id);
      this.stop(id, ID_REUSED);
      this.pending.set(id, { unit, cancellation });
      if (this.ending) this.stop(id, this.ending);
      if (reused) return { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } };
    } catch (error) {
      // The request is still served; it only has no record.
      cancellation.dispose();
      this.ctx.log.error("A request could not be opened as a unit of work", undefined, { error });
    }
    return undefined;
  }

  sent(message: JSONRPCMessage): void {
    const response = responseOf(message);
    const request = response && this.pending.get(response.id);
    if (!response || !request) return;
    const failure =
      request.failure ??
      (response.error ? responseFailure(response.error, request.answered === true) : undefined);
    this.settle(response.id, request, failure);
  }

  /** Ends every request, and each one still being opened as soon as it is open. */
  closed(ending: Ending): void {
    this.ending = ending;
    for (const id of [...this.pending.keys()]) this.stop(id, ending);
  }

  serving(id: RequestId): ServedRequest {
    const request = this.pending.get(id);
    return {
      answered: () => {
        if (request) request.answered = true;
      },
      failed: (failure) => {
        if (request) request.failure = failure;
      },
    };
  }

  context(id: RequestId): InvokeContext {
    return this.pending.get(id)?.unit.context ?? this.ctx.rootContext();
  }

  /** A request ended from outside, unanswered. */
  private stop(id: RequestId, { reason, severity }: Ending): void {
    const request = this.pending.get(id);
    if (!request) return;
    request.cancellation.cancel(reason);
    this.pending.delete(id);
    this.write(request, "cancelled", severity, "Request cancelled");
  }

  private settle(id: RequestId, request: Pending, failure: McpFailure | undefined): void {
    this.pending.delete(id);
    if (!failure) {
      this.write(request, "ok", SEVERITY.debug, "Request completed");
      return;
    }
    // A failure the server answered deliberately is a refusal; anything else reads as
    // the throw it is.
    const outcome: SpanOutcome = failure.claimed ? "rejected" : outcomeOf(failure.error);
    const unclaimed = isUnclaimed(failure);
    const severity = unclaimed
      ? SEVERITY.error
      : outcome === "rejected"
        ? SEVERITY.info
        : SEVERITY.debug;
    this.write(
      request,
      outcome,
      severity,
      unclaimed ? "Request failed" : outcome === "cancelled" ? "Request cancelled" : "Request completed",
      failure,
    );
  }

  private write(
    { unit, cancellation }: Pending,
    outcome: SpanOutcome,
    severity: number,
    message: string,
    failure?: McpFailure,
  ): void {
    // Nothing was thrown for a tool's own `isError`, so its record holds no error.
    const detail = failure?.toolError
      ? { attributes: { "error.type": "tool_error" } }
      : { error: failure?.error };
    void unit.settle(outcome, {
      ...detail,
      completionRecord: { severity, message, eventName: "mcp.server.operation" },
    });
    cancellation.dispose();
  }
}
