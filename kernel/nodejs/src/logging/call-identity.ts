import type { InvokeContext } from "@telorun/sdk";
import { formatSpanCounter } from "./span-id.js";

/**
 * Which piece of work a record, or a measurement's exemplar, belongs to —
 * `kernel/specs/logging.md` §7.2 and §7.6. One context decides all of it: a context
 * carrying no span yields no trace ids, never another's.
 */
export interface CallIdentity {
  /** The unit of work (`telo.unit.id`). */
  readonly unit?: string;
  readonly span?: { readonly traceId: string; readonly spanId: string; readonly traceFlags?: number };
}

/** The identity of `context`, else of the ambient dispatch; the host supplies it. */
export type CallIdentityProvider = (context: InvokeContext | undefined) => CallIdentity | undefined;

export function callIdentityOf(context: InvokeContext | undefined): CallIdentity | undefined {
  if (context === undefined) return undefined;
  const { unit, traceId, invocationId } = context;
  const spanId = traceId === undefined || invocationId === undefined ? undefined : formatSpanCounter(invocationId);
  if (unit === undefined && spanId === undefined) return undefined;
  return {
    ...(unit === undefined ? {} : { unit }),
    ...(spanId === undefined ? {} : { span: { traceId: traceId!, spanId } }),
  };
}
