import {
  durationMs,
  resolveInvocableDispatcher,
  retryAfterMs,
  retryAttempts,
  type InvokeContext,
  type InvokeStepRetry,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { InvokeError, isCelDuration, isCelTimestamp, timestampNanos } from "@telorun/sdk";
import { MessageReader } from "./queue-operation.js";
import { resolveQueueStore, type QueueError } from "./queue-store-contract.js";
import { durationOfMs, WorkerLoop, type Delivery, type WorkerHost, type WorkerPolicy } from "./worker-loop.js";

/** A lease when `lease` is omitted, and the grace when `shutdownGrace` is: the
 *  documented defaults, filled here because a schema default at a duration
 *  slot is plain JSON nothing decodes. */
export const DEFAULT_LEASE_MS = 30_000;
export const DEFAULT_SHUTDOWN_GRACE_MS = 5_000;

export interface ConsumerResource {
  kind?: string;
  metadata: { name: string; module?: string };
  queue?: unknown;
  /** Queue.Worker's only: claim just the ids starting with it. */
  idPrefix?: string;
  invoke?: unknown;
  inputs?: Record<string, unknown>;
  concurrency?: number | bigint;
  lease?: unknown;
  timeout?: unknown;
  shutdownGrace?: unknown;
  defer?: unknown;
  retry?: InvokeStepRetry;
  onDead?: { invoke?: unknown; inputs?: Record<string, unknown> };
}

/**
 * The delivery rules Queue.Worker and Queue.Drain share, read once from the
 * resource: the policy the loop runs under and the host it runs against.
 */
export class ConsumerDelivery {
  readonly policy: WorkerPolicy;

  constructor(
    private readonly label: string,
    private readonly resource: ConsumerResource,
    private readonly ctx: ResourceContext,
  ) {
    const leaseMs = this.durationField("lease", DEFAULT_LEASE_MS);
    this.policy = {
      concurrency: Number(resource.concurrency ?? 1),
      lease: durationOfMs(leaseMs),
      leaseMs,
      timeoutMs: this.durationField("timeout"),
      shutdownGraceMs: this.durationField("shutdownGrace", DEFAULT_SHUTDOWN_GRACE_MS),
      retry: { ...resource.retry, attempts: retryAttempts(resource.retry) },
    };
  }

  host(): WorkerHost {
    const ctx = this.ctx;
    const resource = this.resource;
    const store = resolveQueueStore(ctx, resource.queue, () => `${this.label}: 'queue'`, "Queue.Queue");
    const reader = new MessageReader(store.settings(), ctx);
    const handler = resolveInvocableDispatcher(resource.invoke, ctx, () => this.label);
    const onDead = resource.onDead?.invoke
      ? resolveInvocableDispatcher(resource.onDead.invoke, ctx, () => `${this.label}: 'onDead'`)
      : undefined;
    const ref = { kind: resource.kind ?? "Queue.Worker", name: resource.metadata.name };
    // Both handlers run inside the zone the `invoke` slot declares; the entry a
    // zone mints names this resource and nothing about the slot, so the
    // dead-letter handler's zone is the same one its own annotation declares.
    const inZone = (dispatch: typeof handler, inputs: Record<string, unknown>, invokeCtx: InvokeContext) =>
      ctx.withZone("invoke", (zoneCtx) => dispatch(inputs, zoneCtx), invokeCtx);
    return {
      store,
      log: ctx.log,
      read: (message) => reader.read(message.body, message.generation),
      clock: ctx.clock,
      createCancellationSource: () => ctx.createCancellationSource(),
      rootContext: (cancellation) => ctx.rootContext(cancellation ? { cancellation } : undefined),
      openUnit: (message, cancellation) =>
        ctx.openUnit({
          ref,
          label: `${resource.metadata.name} deliver`,
          attributes: {
            "telo.queue.message.id": message.id,
            "telo.queue.delivery.attempt": message.attempt,
          },
          cancellation,
          ...(message.traceparent === undefined
            ? {}
            : {
                inbound: {
                  traceparent: message.traceparent,
                  ...(message.tracestate === undefined ? {} : { tracestate: message.tracestate }),
                },
              }),
        }),
      runHandler: (delivery, message, invokeCtx) =>
        inZone(
          handler,
          ctx.expandValue(resource.inputs ?? {}, { message, delivery: celDelivery(delivery) }) ?? {},
          invokeCtx,
        ),
      ...(onDead
        ? {
            runOnDead: (delivery: Delivery, message: unknown, error: QueueError, invokeCtx: InvokeContext) =>
              inZone(
                onDead,
                ctx.expandValue(resource.onDead?.inputs ?? {}, {
                  message,
                  delivery: celDelivery(delivery),
                  error: celError(error),
                }) ?? {},
                invokeCtx,
              ),
          }
        : {}),
      ...(resource.defer === undefined
        ? {}
        : {
            deferMs: (delivery: Delivery, message: unknown, result: unknown) =>
              this.deferMs(ctx.expandValue(resource.defer, { result, message, delivery: celDelivery(delivery) })),
          }),
      retryAfterMs: (err) =>
        retryAfterMs(this.policy.retry, err, (expression, error) => ctx.expandValue(expression, { error }), {
          describe: this.label,
        }),
      random: Math.random,
    };
  }

  /** A `defer` value as a wait in ms from now: null completes the message. */
  private deferMs(value: unknown): number | undefined {
    if (value === null || value === undefined) return undefined;
    if (isCelDuration(value)) return Math.max(0, durationMs(value) ?? 0);
    if (isCelTimestamp(value)) {
      const dueMs = Number(timestampNanos(value) / 1_000_000n);
      return Math.max(0, dueMs - Number(timestampNanos(this.ctx.now()) / 1_000_000n));
    }
    throw new InvokeError(
      "ERR_QUEUE_DEFER_INVALID",
      `${this.label}: 'defer' must yield a duration, a timestamp or null.`,
    );
  }

  private durationField(field: "lease" | "timeout" | "shutdownGrace", fallback?: number): number {
    const value = this.resource[field];
    if (value === undefined && fallback !== undefined) return fallback;
    const ms = durationMs(value);
    if (ms === undefined) {
      throw new Error(`${this.label}: '${field}' must be a duration or an integer number of milliseconds.`);
    }
    return ms;
  }
}

/** `delivery` as CEL reads it: the attempt an int. */
function celDelivery(delivery: Delivery): Record<string, unknown> {
  return {
    messageId: delivery.messageId,
    attempt: BigInt(delivery.attempt),
    enqueuedAt: delivery.enqueuedAt,
  };
}

function celError(error: QueueError): Record<string, unknown> {
  return {
    code: error.code,
    message: error.message,
    ...(error.data === undefined ? {} : { data: error.data }),
  };
}
