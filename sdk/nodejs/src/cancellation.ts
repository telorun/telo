import { timestampMillis, type CelTimestamp } from "@telorun/cel";
import type { AttemptRecord } from "./attempt-record.js";
import { InvokeError } from "./invoke-error.js";
import type { Clock } from "./clock.js";
import { RuntimeError } from "./types.js";
import type { DurableRunHandle } from "./durable-run.js";
import type { ResourceHandle } from "./resource-instance.js";

/**
 * Cooperative invocation cancellation — the standard source/token split.
 *
 * A {@link CancellationToken} is the read-only side handed to controllers as the
 * `cancellation` member of the {@link InvokeContext} second argument: poll it
 * (`isCancelled`), subscribe (`onCancelled`), bail (`throwIfCancelled`), or hand
 * its `signal` to a Web API (`fetch`, `streamText`). The writable
 * {@link CancellationSource} behind it — `cancel` / `cancelAt` / `cancelAfter` —
 * is held only by the kernel, embedders, and trigger modules, never by the
 * controllers that observe the token.
 *
 * A deadline is not a separate concept: `cancelAt(at)` arms the token to trip at
 * an instant, so any code holding a deadline schedules a cancellation and every
 * honoring leaf gets timeout behavior for free. Both run on the source's clock:
 * the kernel's for `ctx.createCancellationSource()`, where `cancelAt` takes an
 * instant `ctx.now()` reads and `cancelAfter(ms)` a duration on it, and the one
 * handed to the free `createCancellationSource(clock)` otherwise.
 */

export const ERR_INVOKE_CANCELLED = "ERR_INVOKE_CANCELLED";

export interface CancellationToken {
  /** Synchronous poll — `true` once the owning source has cancelled. */
  readonly isCancelled: boolean;
  /** Human-readable reason supplied to `cancel`/the deadline, if any. */
  readonly reason: string | undefined;
  /** `AbortSignal` escape hatch for handing off to Web APIs (`fetch`,
   *  `streamText`). Aborts when the source cancels, its `reason` the
   *  `ERR_INVOKE_CANCELLED` error {@link throwIfCancelled} raises. */
  readonly signal: AbortSignal;
  /** Subscribe to cancellation. Fires immediately if already cancelled.
   *  Returns an unsubscribe function. */
  onCancelled(listener: (reason: string | undefined) => void): () => void;
  /** Throw `ERR_INVOKE_CANCELLED` if cancelled; otherwise no-op. */
  throwIfCancelled(): void;
}

/**
 * One open execution zone — see `kernel/specs/execution-zones.md`. Identities
 * and nothing else: no provider-private payload rides here (a provider keys its
 * own map on the entry), so the contract stays serializable across the ABI and
 * another module's open transaction is never readable from the ambient stack.
 */
export interface ZoneEntry {
  /** Canonical `<module>.<Kind>` of the providing kind — what a requirement names. */
  readonly kind: string;
  readonly provider: ResourceHandle;
  /** The instances the zone is keyed on: the one the provider's correlation-key
   *  pointer resolved to first, then each resource its kind enlists
   *  (`x-telo-zone-enlists`), breadth-first. Absent or empty = uncorrelated. */
  readonly keys?: readonly ResourceHandle[];
}

/**
 * The out-of-band second argument every `invoke()` receives. Intentionally an
 * extensible object rather than a bare token so future per-invoke concerns
 * (trace, idempotency) can join without a breaking signature change.
 */
export interface InvokeContext {
  readonly cancellation: CancellationToken;
  /** Monotonic id minted by the kernel for this invocation — present only while
   *  tracing is active (a debug consumer is attached, or a trace sink is). Lets
   *  controllers correlate their work with the trace. */
  readonly invocationId?: number;
  /** The {@link invocationId} of the invocation that dispatched this one, or
   *  `undefined` at a trace root. Reconstructs the call tree on the consumer. */
  readonly parentInvocationId?: number;
  /** The trace this invocation belongs to — minted at the root span and inherited
   *  by every descendant. Present only while tracing. Groups all spans of one
   *  trace the way OpenTelemetry's `trace_id` does (an exporter maps it directly),
   *  independent of the parent chain. */
  readonly traceId?: string;
  /** Zones open around this invocation, outermost first. Absent = none. */
  readonly zones?: readonly ZoneEntry[];
  /** The unit of work this invocation is part of ({@link ResourceContext.openUnit}): its id,
   *  16 lowercase hex characters, which every record logged on this context carries as
   *  `telo.unit.id`. Present whether or not tracing is on; a root context, detached work and
   *  a service's `run()` carry none. */
  readonly unit?: string;
  /**
   * The durable run this invocation is executing inside, when there is one —
   * the replay seam the step engine journals through
   * (`kernel/specs/durable-execution.md`).
   *
   * **Its own member, not a `ZoneEntry` payload.** The durable zone IS a real
   * zone and rides the stack above, but an entry is identities only *because*
   * that keeps it ABI-serializable and stops any controller reading another
   * module's open state off the stack. A run handle is a live object with
   * methods, and hanging it on the entry would trade that property away for
   * every zone, durable or not. The landed payload rule (provider-private state
   * lives on an instance injected across the boundary) cannot carry it either —
   * a nested `Run.Sequence` holds no durable reference, so a sequence two levels
   * down has no injected instance to read from.
   *
   * The consequence, stated rather than implied: unlike {@link zones}, this
   * member does **not** cross the ABI. The kernel is a pure conduit — it carries
   * the handle and never calls it — so a second runtime threads a handle it
   * owns rather than deserializing this one.
   *
   * Picked up by every nested dispatch, which is what makes nesting work with no
   * per-module effort: a nested sequence, in this module or across an import
   * boundary, journals its steps under the outer step's path, so a crash inside
   * it resumes inside it.
   */
  readonly durable?: DurableRunHandle;
  /**
   * The journal path of the step whose dispatch led here, when this invocation
   * is inside a durable run.
   *
   * The other half of carriage, and without it nesting is silently wrong rather
   * than merely unsupported: a nested step body that started its own paths at
   * `steps` would record `steps/<name>` for every body in the run, so two nested
   * bodies with a same-named step share one key. First-writer-wins then hands
   * the second the first's RESULT — and when both dispatch the same target there
   * is no mismatch to detect, so the run continues with a value produced for a
   * different step.
   *
   * A nested engine reads this as the base its own step paths hang under, which
   * is what makes "a crash inside a nested body resumes inside it" true. Absent
   * at the top of a run, where the base is `steps`.
   */
  readonly durablePath?: string;
  /**
   * Where the caller wrote this dispatch's inputs: an RFC 6901 pointer into the
   * calling resource's own declaration (`/steps/1/inputs`). Absent when the
   * caller knows no written place.
   *
   * **Per dispatch, never inherited**: it describes the call that carries it, so
   * a context derived for a nested dispatch drops it ({@link deriveContext}),
   * and the kernel reads it at the dispatch it arrives on and hands the target a
   * context without it. An error's `inputPointer` is joined onto it there.
   */
  readonly inputsAt?: string;
  /**
   * Where the caller makes this dispatch: an RFC 6901 pointer into the calling
   * resource's own declaration (`/steps/1`, `/targets/0`) — the pointer of the
   * caller's frame in a failure's trace. Handled exactly as {@link inputsAt}:
   * per dispatch, never inherited, stripped from the target's context.
   */
  readonly calledAt?: string;
  /**
   * The scope run this dispatch is issued from: the opaque
   * {@link ScopeContext.runIdentity} of a run the issuing holder opened, so the
   * runtime redacts the run's sensitive values from this dispatch's trace
   * payload. An identity, never a value. Handled exactly as {@link inputsAt}:
   * per dispatch, never inherited, stripped from the target's context.
   */
  readonly scopeRun?: object;
  /**
   * The dispatch this context belongs to, as the runtime's opaque owner: a
   * stream from a `with:` scope that reaches this dispatch's body is held for it
   * and cancelled once the dispatch ends without having passed it on. Replaced
   * by the runtime at every dispatch and inherited by every context derived
   * from this one ({@link deriveContext}), so a controller forwards it simply
   * by forwarding its context. A context built as a fresh literal carries none,
   * and a scoped stream handed to a dispatch under it is cancelled at once.
   * An identity, never a value.
   */
  readonly owner?: object;
  /**
   * The attempt of a retry loop this invocation runs under, which every nested
   * dispatch writes into ({@link openAttempt}). Inherited by every derived
   * context; a detached task, a trigger's dispatch and the body of a call the
   * kernel entered carry none. Like {@link durable} it never crosses the ABI:
   * the kernel keeps the record, and a carrier sends its id.
   */
  readonly attempt?: AttemptRecord;
}

/**
 * The ONE way to build a context derived from another. A fresh object literal
 * at a rebuild site silently drops every field it does not restate — with
 * `zones` that means the stack survives with tracing off and vanishes under
 * `--debug`, a safety property flipping on a debug flag. Every context-rebuild
 * site (the kernel's tracing branches, span derivation) goes through here so a
 * field added to {@link InvokeContext} propagates without each site opting in.
 *
 * The members that do not propagate are the per-dispatch `inputsAt`, `calledAt`
 * and `scopeRun`: each is kept only when `overrides` states it. `owner` does
 * propagate, so a context derived to swap the cancellation token (a timeout, a
 * per-attempt source) stays owned by the dispatch it was derived in — and so
 * does `attempt`, so what it dispatches is recorded where the attempt is judged.
 */
export function deriveContext(base: InvokeContext, overrides: Partial<InvokeContext>): InvokeContext {
  const { inputsAt, calledAt, scopeRun, ...inherited } = base;
  return { ...inherited, ...overrides };
}

/** How an invocation ended.
 *
 *  `parked` is its own outcome and not a flavour of failure: a suspended
 *  invocation neither succeeded nor failed, and recording it as failed would
 *  make a trace say the run broke every time it waited. */
export type SpanOutcome = "ok" | "failed" | "rejected" | "cancelled" | "parked";

/** Options for {@link ResourceContext.openSpan}. */
export interface OpenSpanOptions {
  /** The resource the span is attributed to (an inbound transport's listener,
   *  e.g. the `Http.Server`). Becomes the span's `ref`. */
  ref: { kind: string; name: string };
  /** The span's name (e.g. `"POST /feedback"`, `"chat gpt-4o"`). Defaults to the
   *  resource's name. */
  label?: string;
  /** Structured attributes (e.g. `{ method, path }`). Map to OTel span attributes. */
  attributes?: Record<string, unknown>;
  /** Continue an upstream distributed trace instead of rooting a new one: the W3C
   *  Trace Context headers exactly as they arrived. A valid `traceparent` makes the
   *  span a child of the upstream span, in the upstream trace, and wins over the
   *  base context's span; an invalid or all-zero one is ignored in full and the
   *  span roots a new trace. */
  inbound?: { traceparent: string; tracestate?: string };
}

/** The current span as W3C Trace Context headers — what one process hands another
 *  so the work it starts continues this trace. {@link OpenSpanOptions.inbound}
 *  takes it back unchanged. */
export interface TraceCarrier {
  readonly traceparent: string;
  readonly tracestate?: string;
}

/** What {@link OpenSpan.settle} may add to the span it closes. */
export interface SpanSettleDetail {
  /** Attributes learned while the span was open (token counts, an error's
   *  `error.type`). Merged over the attributes the span was opened with. */
  attributes?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Handle returned by {@link ResourceContext.openSpan}. */
export interface OpenSpan {
  /** Thread into `invokeResolved` so the handler nests under the span. */
  readonly context: InvokeContext;
  /** Close the span with an outcome (emits the span's `end` event, and hands the
   *  finished span to every attached trace sink). Idempotent. */
  settle(outcome: SpanOutcome, detail?: SpanSettleDetail): Promise<void>;
}

export interface CancellationSource {
  readonly token: CancellationToken;
  /** The {@link InvokeContext} wrapping this source's token — pass to
   *  `invokeResolved(..., source.context)` to seed an invocation tree. */
  readonly context: InvokeContext;
  cancel(reason?: string): void;
  /** Arm cancellation at an instant (a deadline), on the source's clock — the
   *  minting kernel's, `ctx.now()`'s, for `ctx.createCancellationSource()`. */
  cancelAt(at: CelTimestamp): void;
  /** Arm cancellation `ms` milliseconds from now, on the same clock. */
  cancelAfter(ms: number): void;
  /** Release a pending deadline timer and subscribers without cancelling.
   *  Triggers that arm `cancelAt` (lambda deadline, embedder `deadlineAt`) call
   *  this in a `finally` once the invoke settles, so an early finish doesn't pin
   *  the source + timer alive until the deadline. Idempotent. */
  dispose(): void;
}

function cancellationErrorOf(reason: string | undefined): InvokeError {
  return new InvokeError(ERR_INVOKE_CANCELLED, reason ?? "Invoke cancelled");
}

class CancellationTokenSource implements CancellationSource {
  readonly #controller = new AbortController();
  #cancelled = false;
  #reason: string | undefined;
  readonly #listeners = new Set<(reason: string | undefined) => void>();
  readonly #clock: Clock;
  #disarm: (() => void) | undefined;
  readonly token: CancellationToken;
  readonly context: InvokeContext;

  constructor(clock: Clock) {
    this.#clock = clock;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const source = this;
    this.token = {
      get isCancelled() {
        return source.#cancelled;
      },
      get reason() {
        return source.#reason;
      },
      get signal() {
        return source.#controller.signal;
      },
      onCancelled(listener) {
        if (source.#cancelled) {
          listener(source.#reason);
          return () => {};
        }
        source.#listeners.add(listener);
        return () => source.#listeners.delete(listener);
      },
      throwIfCancelled() {
        if (source.#cancelled) {
          throw cancellationErrorOf(source.#reason);
        }
      },
    };
    this.context = { cancellation: this.token };
  }

  cancel(reason?: string): void {
    if (this.#cancelled) return;
    this.#cancelled = true;
    this.#reason = reason;
    this.#disarmDeadline();
    this.#controller.abort(cancellationErrorOf(reason));
    const listeners = [...this.#listeners];
    this.#listeners.clear();
    for (const listener of listeners) listener(reason);
  }

  cancelAt(at: CelTimestamp): void {
    this.cancelAfter(timestampMillis(at) - this.#clock.now());
  }

  cancelAfter(delay: number): void {
    if (this.#cancelled) return;
    if (delay <= 0) {
      this.cancel("deadline-exceeded");
      return;
    }
    this.#disarmDeadline();
    this.#disarm = this.#clock.schedule(delay, () => this.cancel("deadline-exceeded"));
  }

  dispose(): void {
    this.#disarmDeadline();
    this.#listeners.clear();
  }

  #disarmDeadline(): void {
    this.#disarm?.();
    this.#disarm = undefined;
  }
}

/** A source whose deadlines run on `clock`: a controller passes `ctx.clock`, a test a
 *  `ManualClock`, a host outside any kernel `HOST_CLOCK`. Its context owns nothing. */
export function createCancellationSource(clock: Clock): CancellationSource {
  // A controller bundled against an earlier SDK calls this with no clock.
  if (typeof clock?.schedule !== "function") {
    throw new RuntimeError(
      "ERR_INVALID_VALUE",
      "createCancellationSource needs the clock its deadlines run on: pass ctx.clock in a controller, HOST_CLOCK outside any kernel.",
    );
  }
  return new CancellationTokenSource(clock);
}

// Shared never-aborting signal for the sentinel token, so the common dispatch
// path allocates no AbortController for invokes that never touch cancellation.
const neverController = new AbortController();

/** A token that is never cancelled — the sentinel used by the kernel's hot
 *  dispatch path when no source has been seeded for an invocation tree. */
export const NEVER_CANCELLED: CancellationToken = {
  isCancelled: false,
  reason: undefined,
  get signal() {
    return neverController.signal;
  },
  onCancelled() {
    return () => {};
  },
  throwIfCancelled() {},
};

/** The shared {@link InvokeContext} carrying {@link NEVER_CANCELLED}. */
export const UNCANCELLABLE_CONTEXT: InvokeContext = { cancellation: NEVER_CANCELLED };

/** Recognizes the cancellation error by code, dual-realm safe (no `instanceof`). */
export function isCancellationError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === ERR_INVOKE_CANCELLED
  );
}
