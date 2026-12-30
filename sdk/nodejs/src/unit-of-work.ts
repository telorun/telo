import { isCancellationError, type CancellationSource, type InvokeContext, type SpanOutcome } from "./cancellation.js";
import { isSuspension } from "./durable-suspension.js";
import { isInvokeError } from "./invoke-error.js";
import type { SeverityNumber } from "./log-severity.js";

/**
 * A unit of work: one piece of work an inbound transport receives — a request, a
 * message, a tick, an action (`kernel/specs/logging.md` §7.6). One open / settle
 * pair feeds the unit's completion record and, while tracing is on, its span.
 */

/** Options for {@link ResourceContext.openUnit}. */
export interface OpenUnitOptions {
  /** The resource that received the work, which the span is attributed to. */
  ref: { kind: string; name: string };
  /** The span's name: low-cardinality (`"POST /checkout"`, `"receiptWorker deliver"`). */
  label: string;
  /** What is known when the work arrives. On the completion record and the span. */
  attributes?: Record<string, unknown>;
  /** The source this unit's work runs under, from `ctx.createCancellationSource()`. */
  cancellation?: CancellationSource;
  /** The W3C Trace Context headers the work arrived with. A valid `traceparent` makes the
   *  unit's span a child of the upstream span; anything else roots a new trace. */
  inbound?: { traceparent: string; tracestate?: string };
}

/** The transport's own record of how a unit ended. */
export interface CompletionRecord {
  severity: SeverityNumber;
  message: string;
  eventName: string;
}

/** How a unit ended, beyond its outcome. */
export interface UnitSettleDetail {
  /** What was learned while the unit was open. Wins over the opening attributes and over
   *  those set with {@link ResourceContext.setUnitAttributes}. */
  attributes?: Record<string, unknown>;
  /** The failure that decided the unit: the completion record's `error`, and the source of
   *  `error.type` on a `rejected` or `failed` unit whose `attributes` give none. */
  error?: unknown;
  /** The record to write, or `null` when the transport's own level setting quiets it. */
  completionRecord: CompletionRecord | null;
}

/** An open unit of work, returned by {@link ResourceContext.openUnit}. */
export interface OpenUnit {
  /** The unit's context: dispatch the unit's work on it, and pass it as `context` to every
   *  log call about the unit. */
  readonly context: InvokeContext;
  /** End the unit: the completion record is written before this returns, the span closed.
   *  Idempotent, and never rejects because a sink failed. */
  settle(outcome: SpanOutcome, detail: UnitSettleDetail): Promise<void>;
}

/** The outcome a thrown value means, as the kernel's own dispatch spans read it: a
 *  cancellation `cancelled`, a durable suspension `parked`, a structured coded error
 *  (`InvokeError`) `rejected`, anything else `failed`. */
export function outcomeOf(thrown: unknown): SpanOutcome {
  if (isCancellationError(thrown)) return "cancelled";
  if (isSuspension(thrown)) return "parked";
  return isInvokeError(thrown) ? "rejected" : "failed";
}
