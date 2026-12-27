import { openAttempt, type AttemptedCall } from "./attempt-record.js";
import type { Invocable } from "./capabilities/invokable.js";
import {
  type CancellationToken,
  ERR_INVOKE_CANCELLED,
  type InvokeContext,
  UNCANCELLABLE_CONTEXT,
  createCancellationSource,
  deriveContext,
  isCancellationError,
} from "./cancellation.js";
import type { Clock } from "./clock.js";
import type { CompiledValue } from "./compiled-value.js";
import { isAmbientContractErrorCode } from "./contract-errors.js";
import {
  durableHandleOf,
  GUARD_DECISION_SEGMENT,
  journalingSuppressed,
  stepPath,
  type DurableRunHandle,
  type DurableTarget,
} from "./durable-run.js";
import {
  SUSPENDING_BACKOFF_MS,
  assertMaySuspend,
  isSuspension,
  parkRun,
} from "./durable-suspension.js";
import type { OpenZoneAttributes } from "./zone-attribute.js";
import { integerInput } from "./bigint-json.js";
import { isCelDuration } from "./cel-value-identity.js";
import { durationMs, tryParseDurationMs } from "./duration.js";
import { fileStepResult, stepLabel } from "./emitted-step.js";
import { InvokeError, isInvokeError, strandInputPointer } from "./invoke-error.js";
import type { Logger } from "./logger.js";
import { RuntimeError } from "./types.js";
import { errorTypeOf } from "./span-error-type.js";
import { predicateResult } from "./step-predicate.js";
import { isKindRef, refSentinelTarget, type KindRef, type ScopeContext } from "./ref.js";
import { getRefIdentity, type ResourceInstance } from "./resource-instance.js";

/**
 * Retry policy for a single invoke step.
 *
 * The field names are `Http.Request`'s, deliberately: two spellings of one
 * concern in one standard library is how an author learns that backoff means
 * something different depending on where it is written. `delay` is the older
 * duration-string spelling, kept because published manifests carry it, and read
 * as `initialDelay` when that is absent.
 *
 * The delays are `Telo.Duration` slots: a manifest's text or integer has been
 * decoded into a duration by the time a policy reaches here, and a policy
 * assembled in code may carry an integer number of milliseconds instead.
 *
 * Consumed HERE, in the leaf, rather than passed to `ctx.invoke`. The leaf has
 * four dispatch branches and only one of them went through `ctx.invoke`, so a
 * policy handed downstream was silently ignored for a pre-injected `!ref` — the
 * dominant shape — and no kernel path ever read it. Owning it at the one place
 * every branch passes through is what makes the field mean anything at all.
 */
export interface InvokeStepRetry {
  /** Re-attempts after the first try. 0 (or absent) disables retrying. */
  attempts?: number | bigint;
  /** Wait before the first re-attempt: a duration, or integer milliseconds. */
  initialDelay?: unknown;
  /** Multiplier applied to the delay after each re-attempt. */
  factor?: number | bigint;
  /** Ceiling on the delay between re-attempts: a duration, or integer milliseconds. */
  maxDelay?: unknown;
  /** `full` picks each delay uniformly from [0, delay], decorrelating a fleet
   *  that failed together. */
  jitter?: "none" | "full";
  /** DEPRECATED duration string (`"250ms"`, `"1s"`) — read as `initialDelay`. */
  delay?: string;
  /**
   * Error codes that end the loop immediately instead of consuming the budget.
   *
   * The leaf's built-in exclusions are the ones decidable WITHOUT judgement —
   * cancellation, and the kernel's verdicts on the shape of the call. Whether a
   * DOMAIN failure is worth re-attempting is not decidable here at all: an
   * `ERR_PAYMENT_DECLINED` and an `ERR_UPSTREAM_TIMEOUT` are the same shape to
   * this loop, and only the author knows that re-presenting a declined card
   * changes nothing. Without this, every terminal domain failure is retried to
   * exhaustion — which is not merely wasted time but, for a non-idempotent
   * target, N extra attempts at a side effect.
   *
   * Named by CODE rather than by a predicate because a code is what crosses
   * every boundary this has to survive: a manifest declares it, `catches:`
   * already matches on it, and a relocating backend ships it as data. Both
   * hosted engines express the same knob — Temporal's non-retryable error types,
   * Restate's terminal-versus-retryable split — so a policy written here means
   * the same thing wherever the step ends up executing.
   */
  nonRetryable?: string[];
  /**
   * CEL over `error` — the failure just caught — evaluated before each
   * re-attempt: a duration replaces the computed backoff, null keeps it. Capped
   * by `maxDelay` and never jittered, since it is the failure's own statement of
   * when to come back rather than a curve to spread.
   */
  retryAfter?: unknown;
}

/**
 * The canonical leaf step shared by the kernel's boot `targets` runner and the
 * `Run.Sequence` controller. `invoke` carries a resolved `{ kind, name }` ref
 * (or a pre-resolved instance once Phase 5 injection / inline resolution ran).
 */
export interface InvokeStep {
  name: string;
  when?: boolean | CompiledValue;
  invoke: KindRef<Invocable> | Invocable;
  inputs?: Record<string, unknown>;
  retry?: InvokeStepRetry;
  /**
   * How long ONE attempt may take, in milliseconds. On elapse the dispatch is
   * cancelled and the step fails `ERR_STEP_TIMEOUT`.
   *
   * Per attempt rather than for the whole loop, matching Temporal's
   * start-to-close: a budget spanning the retries would make the last attempt's
   * allowance depend on how slow the earlier ones were, so an author could not
   * state what any single call is allowed to take. A whole-operation bound is a
   * different thing and belongs to whatever owns the operation.
   *
   * It bounds the step rather than the target because the target does not know
   * who is waiting: the same `Http.Request` is a 30-second batch call from one
   * step and a 500ms call on a request path from another. It is also what a
   * backend that chooses WHERE a step executes needs in order to choose —
   * Temporal runs a short step as a local activity and a long one as an
   * activity, which is not a decision a manifest should have to make.
   *
   * Enforced by cancellation, never by abandoning the call: the timeout source
   * is linked to the caller's token and threaded into the dispatch, so a target
   * that honours cancellation stops working rather than continuing unobserved
   * past a deadline nobody is waiting on any more.
   */
  timeout?: unknown;
}

/** An inline flat invoke step on an Application's `targets`. Same as an
 *  {@link InvokeStep} but `name` is optional — it is only needed for
 *  `steps.<name>.result` plumbing, and the boot runner synthesizes one when
 *  omitted. Everything else a dispatch site carries applies here, `retry`
 *  included: both are the same kernel-owned shape, and the schema half now says
 *  so too. Control flow (`if`/`while`/`switch`/`try`) is still Run's. */
export interface InlineInvokeTarget {
  name?: string;
  when?: boolean | CompiledValue;
  invoke: KindRef<Invocable> | Invocable;
  inputs?: Record<string, unknown>;
  retry?: InvokeStepRetry;
}

/** A single Application `targets` entry. The kernel boot runner dispatches by
 *  shape: a bare string or resolved `{ kind, name }` enters a task, a service or
 *  an operation (invoked once with `{}`) through its role's entry point;
 *  `{ ref, when? }` is a guarded run (ref a bare name or a resolved `!ref`);
 *  `{ invoke, ... }` is an inline invoke step executed via `executeInvokeStep`. */
export type BootTarget =
  | string
  | { kind: string; name: string }
  | { ref: string | { kind: string; name: string }; when?: boolean | CompiledValue }
  | InlineInvokeTarget;

/**
 * The context methods the leaf composes. Satisfied structurally by
 * `ResourceContext` (Run.Sequence) and by a kernel-side adapter over the root
 * module context (boot `targets`). The leaf needs nothing else from the kernel.
 */
export interface InvokeStepContext {
  expandValue(value: any, context: Record<string, any>): any;
  invoke<TInputs>(kind: string, name: string, inputs: TInputs, options?: any): Promise<any>;
  /** Open zones with what each declares about its contents — how the leaf and
   *  the engine read the collapse rule. Optional so the structural context stays
   *  satisfiable by a host with no zone machinery; ABSENT MEANS "no zone is
   *  open", which is the direction that journals MORE rather than less, and so
   *  the safe one. */
  zoneAttributes?(ctx?: InvokeContext): readonly OpenZoneAttributes[];
  invokeResolved<TInputs>(
    kind: string,
    name: string,
    instance: ResourceInstance,
    inputs: TInputs,
    /** Seeds the dispatch's invocation context, replacing the ambient — how a
     *  step `timeout:` reaches the target it bounds. Optional so a leaf caller
     *  that never sets one is unchanged. */
    ctx?: InvokeContext,
  ): Promise<any>;
  /** Resolve a cross-module exported instance (`!ref Alias.name`) to its live instance.
   *  Optional — providers that pre-resolve cross-module refs before reaching the leaf
   *  (e.g. the boot-target runner) may omit it. */
  resolveImportedInstance?(alias: string, name: string): ResourceInstance | undefined;
  /** Resolve a module-level sibling by name. Optional for the same reason the
   *  one above is, and read here ONLY to recover a target's declaration site —
   *  the dispatch itself still goes by name through the chokepoint. */
  resolveLocalInstance?(name: string): ResourceInstance | undefined;
  /** The clock a step's `timeout:` and retry backoff run on, and a parked retry's due
   *  instant is read on: the kernel's, which its resource contexts carry. */
  readonly clock: Clock;
  /** Where a retry says that it stopped short of its budget
   *  (`telo.retry.withheld`). */
  readonly log: Logger;
}

/**
 * Per-run state threaded through the leaf. `steps` is the result accumulator
 * (mutated in place); `cel` carries extra CEL variables (e.g. `error` inside a
 * Run.Sequence catch) and is empty at boot; `scope` is present only inside a
 * Run.Sequence `with:` scope.
 */
export interface InvokeStepState {
  steps: Record<string, unknown>;
  cel?: Record<string, unknown>;
  scope?: ScopeContext;
  /**
   * The invocation this step runs inside, forwarded from the composer's own
   * `invoke(inputs, ctx)`.
   *
   * Needed for the WAIT, not for the dispatch. The kernel refuses a dispatch
   * reached after the tree was cancelled, so every step boundary is already a
   * cancellation point through the ambient context — but a backoff between two
   * attempts is time spent inside this leaf, where the kernel's gate cannot see
   * it and the ambient store is deliberately not on the SDK surface (it is one
   * runtime's mechanism; a second-language leaf has no `AsyncLocalStorage`).
   * Passing it explicitly is what makes the wait interruptible in any runtime.
   *
   * Present at boot too: the boot runner forwards the kernel's boot cancellation,
   * which the CLI's SIGINT handler trips, so Ctrl-C ends a target parked in a
   * backoff. Absent only for a caller that assembled a step in code and had no
   * invocation to forward.
   */
  invokeCtx?: InvokeContext;
  /**
   * This step's journal key, when the composer tracks one — see
   * {@link stepPath}. Absent for a caller that assembled a step in code, and for
   * the boot runner, whose targets are not a durable body.
   *
   * Supplied by the composer rather than derived here because a path is a
   * property of the enclosing STRUCTURE (which branch, which loop turn, which
   * fan-out element), and the leaf sees one step.
   */
  journalPath?: string;
  /** Where the step is written, as a predicate refusal names it — the boot
   *  runner's `targets[<i>]`. Defaults to the journal path, else the name. */
  site?: string;
  /** Where this step's `inputs:` are written in the calling resource's
   *  declaration (RFC 6901), sent as the dispatch context's `inputsAt`. Absent
   *  when the composer knows no written place, and never sent without an
   *  `invokeCtx` to carry it, since a context seeded from nothing would replace
   *  the ambient one. */
  inputsAt?: string;
  /** Where this step is written in the calling resource's declaration (RFC 6901),
   *  sent as the dispatch context's `calledAt`: the pointer of the caller's frame
   *  in a failure's trace. Sent under the same conditions as `inputsAt`. */
  calledAt?: string;
}

/**
 * Execute one invoke step: evaluate the `when` guard, expand `inputs`, resolve
 * and invoke the target, then record its result (`fileStepResult`). Knows
 * nothing about control flow — `if`/`while`/`switch`/`try` are the caller's
 * concern.
 */
export async function executeInvokeStep(
  step: InvokeStep,
  ctx: InvokeStepContext,
  state: InvokeStepState,
): Promise<void> {
  const cel = { steps: state.steps, ...state.cel };

  const rawHandle = durableHandleOf(state.invokeCtx);
  // Inside a collapsed region the engine records NOTHING of its own: the region
  // re-runs whole on resume, so per-step entries would describe work that is
  // about to happen again. A resource inside it may still journal directly —
  // which is what lets `Durable.Value` pin an impure evaluation there rather
  // than be a prescription with nowhere to write.
  const handle =
    rawHandle && journalingSuppressed(ctx, state.invokeCtx, rawHandle) ? undefined : rawHandle;
  const path = state.journalPath ?? stepLabel(step);

  // The guard is a decision point like `inputs`: re-derived on a resume, a guard
  // reading a clock or observed state can turn false for a step whose effect
  // already happened, skipping it and leaving `steps.<name>` unset. Keyed in a
  // reserved segment, since the body this step dispatches hangs its own steps
  // directly under `path` and one of them may be named `when`.
  if (step.when !== undefined) {
    const site = `${state.site ?? path}.when`;
    const guard = () => predicateResult(ctx.expandValue(step.when, cel), site);
    const proceed = handle
      ? await handle.decide(stepPath(path, GUARD_DECISION_SEGMENT), "predicate", guard)
      : guard();
    if (!proceed) return;
  }

  // The RESOLVED inputs are journaled, not re-derived. They are read from a CEL
  // scope carrying live readings — `resources.<name>.status` is republished on
  // every dispatch by design — so a fresh process can compute different
  // arguments for the same step and hand them to a target the journal will then
  // answer for, with no mismatch to detect.
  const inputs = (handle
    ? await handle.decide(stepPath(path, "inputs"), "inputs", () =>
        ctx.expandValue(step.inputs ?? {}, cel),
      )
    : ctx.expandValue(step.inputs ?? {}, cel)) as Record<string, unknown>;

  const raw = step.invoke as unknown;
  // The dispatch carries THIS step's path, so anything it reaches that runs a
  // step body of its own hangs those paths under this one rather than starting
  // over at the root. Set only inside a durable run: outside one there is no
  // path to carry, and deriving a context would be a rebuild for nothing.
  // Derived from the RAW handle, not the collapse-suppressed one: collapse
  // suppresses the engine's own per-step entries, never the journal. A
  // `Durable.Value` or a parking kind inside a collapsed region still records
  // directly, and it keys off this path — so dropping it here would give every
  // such resource in the region ONE key inherited from an enclosing level.
  const stepCtx =
    rawHandle && state.invokeCtx
      ? deriveContext(state.invokeCtx, { durablePath: path })
      : state.invokeCtx;
  const execute = () =>
    withStepRetry(step, stepCtx, ctx, rawHandle, path, cel, (attemptCtx) =>
      withStepTimeout(step, attemptCtx, ctx.clock, (dispatchCtx) =>
        dispatch(raw, inputs, ctx, { ...state, invokeCtx: dispatchCtx }),
      ),
    );

  // Retry and the timeout sit INSIDE the handed-over effect, not around it: a
  // re-attempt is part of performing this step once, so a backend that ships the
  // step elsewhere ships its policy with it rather than re-attempting a remote
  // dispatch it does not own. This is also what keeps the attempt loop's own
  // rule intact — the journal records the OUTCOME of the step, and a step whose
  // third attempt succeeded completed once.
  const result = handle
    ? await handle.step(path, targetIdentityOf(raw, ctx, state), inputs, execute)
    : await execute();

  fileStepResult(state.steps, step, result);
}

/**
 * The target's DECLARATION-SITE identity, for a backend that may execute the
 * step somewhere the instance does not exist.
 *
 * Derived from the `!ref` identity the kernel stamps at Phase-5 injection, which
 * is the only declaration-site fact a resolved target carries — instance
 * identity is process-local by construction. Undefined when the step dispatches
 * something with no stamp (a truly anonymous instance), which a local backend
 * handles by simply running `execute` and a relocating one must refuse rather
 * than guess.
 */
function targetIdentityOf(
  raw: unknown,
  ctx: InvokeStepContext,
  state: InvokeStepState,
): DurableTarget | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  // A pre-injected instance carries the stamp already.
  const behind = getRefIdentity(raw as object) ? undefined : instanceBehind(raw, ctx, state);
  const stamped = getRefIdentity(raw as object) ?? (behind && getRefIdentity(behind.instance));
  const ref = referenceIn(raw);
  const kind = stamped?.kind ?? (ref?.kind || undefined);
  const name = stamped?.name ?? ref?.name;
  if (!kind || !name) return undefined;
  return {
    kind,
    name,
    // Whether the name resolved inside a `with:` scope, which is knowable HERE
    // and only here — the resolution is what answers it. The tuple identifying
    // which scope RUN is not derivable yet, so this is what stops such a target
    // being encoded as the module-level resource that shares its name.
    ...(behind?.scoped ? { scoped: true as const } : {}),
    // Carried through verbatim: the kernel derived it at the declaration site,
    // which is the only place it is knowable, and a consumer that must name this
    // target elsewhere has nothing else to name it with.
    ...(stamped?.origin?.module === undefined ? {} : { module: stamped.origin.module }),
    ...(stamped?.origin?.pointer === undefined ? {} : { pointer: stamped.origin.pointer }),
  };
}

/**
 * The live instance behind a step's `invoke:` REF, when this host can name one.
 *
 * A step's slot is not a Phase-5 injection site — it resolves at dispatch — so a
 * step target arrives as a `{kind, name, alias?}` reference and carries no stamp
 * of its own. Reading the instance's is what recovers the declaration site, and
 * the resolution mirrors `dispatch`'s branches exactly so the identity describes
 * the resource the step will actually reach.
 *
 * Reports whether the name resolved inside a `with:` SCOPE as well as what it
 * resolved to, because that is a fact only the resolution knows and it changes
 * what the identity means: a scoped name and a module-level one can be the same
 * string and different resources.
 *
 * Best-effort by design: every resolver here is optional, and a host that
 * supplies none yields an identity of kind and name alone — enough for a local
 * backend, and refused by a relocating one rather than guessed at.
 */
function instanceBehind(
  raw: object,
  ctx: InvokeStepContext,
  state: InvokeStepState,
): { instance: object; scoped: boolean } | undefined {
  const ref = referenceIn(raw);
  if (!ref) return undefined;
  try {
    if (ref.alias && ref.alias !== "Self") {
      const imported = ctx.resolveImportedInstance?.(ref.alias, ref.name) as object | undefined;
      return imported && { instance: imported, scoped: false };
    }
    if (state.scope) {
      // Scope-local FIRST, enclosing module as the fallback — the order
      // `ScopeContext.getInstance` and the CEL `resources` layering already use,
      // so what this reports a name to mean is what the dispatch will reach.
      const scoped = state.scope.getInstance(ref.name) as unknown as object | undefined;
      if (scoped) return { instance: scoped, scoped: true };
    }
    const local = ctx.resolveLocalInstance?.(ref.name) as object | undefined;
    return local && { instance: local, scoped: false };
  } catch {
    // A resolver that throws is answering "not here", and the dispatch below is
    // where that becomes an error with a message about the dispatch. Recovering
    // provenance must not be the thing that reports it.
    return undefined;
  }
}

/**
 * Re-attempt a step's dispatch while its policy allows.
 *
 * Retries a DOMAIN failure and nothing else. There is no status to classify at
 * this level, so the classification cannot be positive — what there is instead is
 * an explicit author instruction, since a step carries `retry:` only because
 * someone wrote it. So the rule is stated as exclusions, and both of them are
 * decidable without judgement:
 *
 *   - **Cancellation.** The invocation has been asked to stop; re-issuing it
 *     ignores that.
 *   - **A contract violation**, and a **resolution failure** — the target does not
 *     exist, cannot be invoked, or is no reference. {@link isAmbientContractErrorCode} names the
 *     first set; {@link UNRETRYABLE_CODES} adds the second. Both are the KERNEL's
 *     verdict on the shape of the call rather than on the work, so they are a
 *     property of the manifest and every re-attempt fails identically — a budget
 *     spent on one is dead time between a typo and the diagnostic that names it,
 *     up to `attempts × maxDelay`. Nothing about a misspelled resource name gets
 *     truer after eight seconds of backoff.
 *   - **A failure its kind says a repeat only repeats** — a code marked
 *     `retryable: false`, carried on the failure ({@link failsAgain}).
 *
 * What the exclusions admit is re-attempted within the budget and only while
 * nothing dispatched under the attempt may have taken effect: each attempt runs
 * under a record of its own ({@link openAttempt}), asked last. A failure withheld
 * with budget left is the step's outcome as it is, logged as
 * `telo.retry.withheld`; the record is never journaled, since a due time is
 * decided only for an attempt that will be repeated.
 *
 * The WAIT between attempts is cancellable, for the first reason above. Every
 * other point in a sequence already is — the kernel refuses a dispatch reached
 * after the tree was cancelled — so a backoff is the one interval where a
 * cancelled run would otherwise stay parked, for up to `attempts × maxDelay`.
 *
 * The scalar defaults come from the schema; the two delays' defaults are
 * stated here and in the shared fragment's descriptions, because a schema
 * `default:` at a duration slot is filled as plain JSON that no runtime decodes.
 *
 * `retryAfter`, when declared, is evaluated over the caught failure before each
 * re-attempt, in the step's own CEL scope with `error` bound beside it.
 */
async function withStepRetry<T>(
  step: InvokeStep,
  invokeCtx: InvokeContext | undefined,
  ctx: InvokeStepContext,
  handle: DurableRunHandle | undefined,
  path: string,
  cel: Record<string, unknown>,
  dispatch: (ctx: InvokeContext | undefined) => Promise<T>,
): Promise<T> {
  const policy = step.retry;
  const attempts = retryAttempts(policy);
  if (!policy || attempts <= 0) return dispatch(invokeCtx);

  const jitter = policy.jitter ?? "full";
  const clock = ctx.clock;

  for (let resend = 0; ; resend++) {
    const attempt = openAttempt(invokeCtx);
    try {
      return await dispatch(attempt.context);
    } catch (err) {
      if (!isRetryable(err, policy.nonRetryable) || resend >= attempts) throw err;
      const { blockedBy } = attempt;
      if (blockedBy !== undefined) {
        reportWithheldRetry(ctx.log, step, err, blockedBy, { resend, attempts });
        throw err;
      }
      // The UN-JITTERED backoff, which is a pure function of the declared policy
      // and the attempt index — and which is therefore what the park decision
      // below turns on. Deciding on the jittered value instead would put
      // `Math.random()` on a control-flow branch inside a determinism contract:
      // the same attempt could sleep on one pass and park on the next, for no
      // reason a reader of the manifest could see. It would also make the static
      // check unstateable, since the analyzer cannot know which way a coin
      // landed. Jitter still does its whole job — spreading re-attempts — on the
      // duration itself, in both branches.
      // A failure that says when to come back replaces the curve, and is waited
      // out as stated: jittering it would come back early half the time.
      const requested = retryAfterMs(
        policy,
        err,
        (expression, error) => ctx.expandValue(expression, { ...cel, error }),
        { describe: `Step '${step.name}'`, data: { step: step.name } },
      );
      const backoff = requested ?? retryBackoffMs(policy, resend);
      const delay = requested === undefined && jitter === "full" ? Math.random() * backoff : backoff;

      // A LONG backoff inside a durable run suspends rather than sleeps, and the
      // attempt state is journaled with it. The obvious reading — only the
      // outcome matters, so journal once — is wrong the moment a backoff
      // suspends: a run that parks mid-retry and resumes in another process must
      // know which attempt it was on, or it restarts the policy from zero and a
      // three-attempt cap becomes unbounded.
      //
      // ONE DECISION PER ATTEMPT, holding when that attempt was due, is the
      // whole mechanism. It needs nothing beyond `decide`: on resume the loop
      // re-runs from attempt zero, each recorded attempt hands back a due time
      // already in the past and is therefore consumed without waiting, and the
      // first UNRECORDED attempt computes a fresh one and parks. The budget is
      // preserved because the replayed attempts still count against it.
      if (handle && backoff >= SUSPENDING_BACKOFF_MS) {
        const attemptPath = stepPath(path, "retry", resend);
        // Integral: the journal stores the instant as a bigint, and jitter or a
        // fractional `factor` makes `delay` fractional.
        const dueAt = (await handle.decide(attemptPath, "value", () =>
          Math.ceil(clock.now() + delay),
        )) as number;
        if (clock.now() < dueAt) {
          // Refused inside a region that promised nothing in it suspends. The
          // check is here rather than at the policy, because a short backoff
          // never suspends and rejecting one would forbid a retry that is
          // perfectly safe in a lease.
          assertMaySuspend(ctx, invokeCtx, { resource: stepLabel(step) || path });
          await parkRun(handle, { path: attemptPath, resource: stepLabel(step) || path }, { at: dueAt });
        }
        continue;
      }

      await waitBeforeResend(clock, delay, invokeCtx?.cancellation, step, err);
    }
  }
}

/** Says that a step's retry stopped with budget left, and which call stopped it. */
function reportWithheldRetry(
  log: Logger,
  step: InvokeStep,
  err: unknown,
  blockedBy: AttemptedCall,
  { resend, attempts }: { resend: number; attempts: number },
): void {
  const errorType = errorTypeOf(err);
  const left = attempts - resend;
  const why =
    blockedBy.code === undefined
      ? "may have taken effect"
      : `failed with ${blockedBy.code}, which does not say that repeating it is safe`;
  log.warn(
    `Step '${stepLabel(step)}' failed with ${errorType} and is not repeated (${left} re-attempt${left === 1 ? "" : "s"} left): ` +
      `${blockedBy.kind} '${blockedBy.name}' ${why}.`,
    {
      "error.type": errorType,
      "telo.resource.kind": blockedBy.kind,
      "telo.resource.name": blockedBy.name,
      "telo.retry.attempt": resend + 1,
      "telo.retry.attempts": attempts,
    },
    { eventName: "telo.retry.withheld" },
  );
}

/**
 * The backoff before attempt `resend + 1`, before jitter.
 *
 * ONE formula, exported because the analyzer needs the same number: it decides
 * statically whether a step's declared policy would park inside a region that
 * cannot be held open, and a second copy of exponential-backoff arithmetic in
 * the analyzer would be a rule that drifts from the behaviour it describes the
 * first time either side gains a knob.
 *
 * Jitter is deliberately NOT applied here. It belongs to the duration, not to
 * the shape of the policy, and the two consumers want the shape: the runtime
 * branches on it (see `withStepRetry`) and the analyzer reports on it.
 *
 * The two delays default here — 250ms and 32s — and nowhere else: a schema
 * `default:` at a duration slot would be filled as plain JSON nothing decodes.
 */
export function retryBackoffMs(policy: InvokeStepRetry, resend: number): number {
  const initial = policyDelayMs(policy.initialDelay, "initialDelay") ?? parseDuration(policy.delay) ?? 250;
  return Math.min(retryMaxDelayMs(policy), initial * Math.pow(retryFactor(policy), resend));
}

/** The policy's re-attempt count: an expression evaluated at creation yields a
 *  CEL integer (a bigint), a literal a number. Anything else is refused. */
export function retryAttempts(policy: Pick<InvokeStepRetry, "attempts"> | undefined): number {
  const value = policy?.attempts;
  if (value === undefined) return 0;
  const attempts = integerInput(value);
  if (attempts === undefined || attempts < 0) {
    throw new RuntimeError("ERR_INVALID_VALUE", "retry.attempts must be a non-negative integer.");
  }
  return attempts;
}

/** The policy's backoff multiplier: a number, or a CEL integer or double. */
export function retryFactor(policy: Pick<InvokeStepRetry, "factor">): number {
  const value = policy.factor;
  if (value === undefined) return 2;
  const factor = Number(value);
  if (!Number.isFinite(factor) || factor < 1) {
    throw new RuntimeError("ERR_INVALID_VALUE", "retry.factor must be a number of at least 1.");
  }
  return factor;
}

/** The policy's ceiling on any one wait, in milliseconds. */
export function retryMaxDelayMs(policy: InvokeStepRetry): number {
  return policyDelayMs(policy.maxDelay, "maxDelay") ?? 32_000;
}

/**
 * A retry delay in milliseconds, or undefined when the field is absent. Anything
 * else is refused rather than read as the default: a delay that is not a duration
 * of at least zero reaching here means the policy was assembled in code wrongly,
 * or computed — and a silently different backoff is the outcome either way.
 */
function policyDelayMs(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  const ms = durationMs(value);
  if (ms === undefined || ms < 0) {
    throw new InvokeError(
      "ERR_INVALID_VALUE",
      `Step retry: '${field}' must be a duration of at least zero, or an integer number of milliseconds.`,
      { field },
    );
  }
  return ms;
}

/**
 * What the policy's `retryAfter` asks to wait before re-attempting after `err`,
 * capped by `maxDelay` — or undefined when it declares none or yields null, which
 * keeps the computed backoff. A result that is neither a duration of at least zero
 * nor null is refused, naming what it produced.
 *
 * Exported for every holder that runs its own loop over the shared policy (a
 * worker re-attempting a delivery): `evaluate` is the holder's CEL evaluation of
 * the expression with `error` bound, and `subject` names the holder in the
 * refusal.
 */
export function retryAfterMs(
  policy: InvokeStepRetry,
  err: unknown,
  evaluate: (expression: unknown, error: RetryErrorView) => unknown,
  subject: { describe: string; data?: Record<string, unknown> },
): number | undefined {
  if (policy.retryAfter === undefined) return undefined;
  const value = evaluate(policy.retryAfter, retryErrorView(err));
  if (value === null) return undefined;
  // A computed value is already the instance; an integer here is CEL's, not a
  // manifest's milliseconds.
  const ms = isCelDuration(value) ? durationMs(value) : undefined;
  if (ms === undefined || ms < 0) {
    throw new InvokeError(
      "ERR_INVALID_VALUE",
      `${subject.describe}: 'retry.retryAfter' must yield a duration of at least zero or null, ` +
        `but produced ${describeProduced(value)}.`,
      { ...subject.data, field: "retryAfter", pendingFailure: describeFailure(err) },
    );
  }
  return Math.min(ms, retryMaxDelayMs(policy));
}

/** The failure a retry policy's CEL reads as `error`. */
export interface RetryErrorView {
  code: string;
  message: string;
  data: unknown;
}

/** The failure a retry policy's CEL reads as `error`. A failure carrying no code
 *  reads as `INTERNAL_ERROR`, as it does inside a `catch:`. */
export function retryErrorView(err: unknown): RetryErrorView {
  const failure = err as { code?: unknown; data?: unknown } | null | undefined;
  return {
    code: typeof failure?.code === "string" ? failure.code : "INTERNAL_ERROR",
    message: err instanceof Error ? err.message : String(err),
    data: failure?.data ?? null,
  };
}

function describeProduced(value: unknown): string {
  if (value === undefined) return "nothing";
  if (Array.isArray(value)) return "a list";
  return typeof value === "object" ? "an object that is not a duration" : `a ${typeof value}`;
}

/** Kernel verdicts on the CALL rather than on the work, beyond the ambient
 *  contract set. A dispatch that cannot resolve its target is a manifest defect;
 *  re-issuing it re-resolves the same name against the same registry. */
const UNRETRYABLE_CODES = new Set(["ERR_RESOURCE_NOT_FOUND", "ERR_RESOURCE_NOT_INVOKABLE", "ERR_REF_UNRESOLVED"]);

/**
 * Whether the kind that failed with `err` says that calling again with the same
 * inputs fails the same way (`throws.codes.<CODE>.retryable: false`). Part of
 * {@link isRetryable}; read alone by a loop that promises at-least-once delivery,
 * which repeats what the rest of that check ends.
 */
export function failsAgain(err: unknown): boolean {
  return isInvokeError(err) && err.retryable === false;
}

/**
 * Whether re-issuing the call that failed with `err` is capable of a different
 * answer: never for a cancellation, a suspension, an ambient contract error, the
 * kernel's verdicts on the call, a failure its kind says a repeat only repeats
 * ({@link failsAgain}), or a code the policy lists in `nonRetryable`.
 * Exported for every holder that runs its own loop over the shared policy.
 */
export function isRetryable(err: unknown, nonRetryable?: readonly string[]): boolean {
  if (isCancellationError(err)) return false;
  // A suspension is not a failure — it is the run leaving. Re-attempting it
  // would park again under the same policy until the budget ran out, and the
  // last attempt would propagate a park the earlier ones had already recorded.
  if (isSuspension(err)) return false;
  if (failsAgain(err)) return false;
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code !== "string") return true;
  // The author's own exclusions, checked beside the built-in ones rather than
  // before or after them: they are the same question — is re-issuing this call
  // capable of a different answer — asked about a domain failure the leaf has no
  // way to classify. A step timeout is never in this set by default; whether a
  // slow call is worth re-attempting is exactly the judgement an author makes.
  if (nonRetryable?.includes(code)) return false;
  return !isAmbientContractErrorCode(code) && !UNRETRYABLE_CODES.has(code);
}

/**
 * Bound ONE attempt, by cancellation rather than by abandonment.
 *
 * A `Promise.race` that simply rejects would leave the call running, holding its
 * connection and eventually completing a side effect nobody is waiting on — the
 * failure mode a timeout is usually adopted to prevent. So a timeout mints a
 * cancellation source, LINKS it to the caller's token (or the caller's
 * cancellation would stop propagating the moment a step declared a bound), and
 * threads its context into the dispatch. A target that honours cancellation
 * stops; one that does not is no worse off than before.
 *
 * The elapse is reported as `ERR_STEP_TIMEOUT` rather than as a cancellation,
 * because the two want opposite follow-ups: a cancelled run was asked to stop,
 * while a timed-out step is a target that is too slow for this call site — and
 * `catches:` can only tell them apart if they carry different codes.
 *
 * The bound is also checked when the answer arrives: a reply can be delivered
 * before the overdue timer runs, so an answer at or past the deadline is a
 * timeout too, whichever of the two the event loop happened to process first.
 */
async function withStepTimeout<T>(
  step: InvokeStep,
  invokeCtx: InvokeContext | undefined,
  clock: Clock,
  dispatch: (ctx: InvokeContext | undefined) => Promise<T>,
): Promise<T> {
  if (step.timeout === undefined) return dispatch(invokeCtx);
  const ms = durationMs(step.timeout);
  if (ms === undefined || !(ms > 0)) {
    throw new InvokeError(
      "ERR_INVALID_VALUE",
      `Step '${step.name}': 'timeout' must be a positive duration, or a positive integer number of milliseconds.`,
      { step: step.name, field: "timeout" },
    );
  }

  const source = createCancellationSource(clock);
  const base = invokeCtx ?? UNCANCELLABLE_CONTEXT;
  // Everything else on the context — zones, tracing, and whatever a later
  // member adds — rides across unchanged. Rebuilding it as a literal here is
  // the drop `deriveContext` exists to prevent.
  const scoped = deriveContext(base, { cancellation: source.token });
  const unlink = invokeCtx?.cancellation.onCancelled((reason) => source.cancel(reason));

  let elapsed = false;
  const startedAt = clock.monotonicNow();
  source.cancelAfter(ms);
  const timedOut = source.token.onCancelled(() => {
    if (!invokeCtx?.cancellation.isCancelled) elapsed = true;
  });
  const exceeded = () =>
    new InvokeError("ERR_STEP_TIMEOUT", `Step '${stepLabel(step)}' exceeded its timeout of ${ms}ms and was cancelled`, {
      step: stepLabel(step),
      timeout: ms,
    });
  const overdue = () => elapsed || (!invokeCtx?.cancellation.isCancelled && clock.monotonicNow() - startedAt >= ms);

  try {
    const result = await dispatch(scoped);
    if (overdue()) throw exceeded();
    return result;
  } catch (err) {
    if (isCancellationError(err) && overdue()) throw exceeded();
    throw err;
  } finally {
    timedOut();
    unlink?.();
    // Releases the pending deadline timer, so a step that finished early does
    // not pin a timer alive until its bound elapses.
    source.dispose();
  }
}

/**
 * Wait out the backoff, or give up the moment the invocation is cancelled.
 *
 * The failure that CAUSED the wait rides in the cancellation's `data`. Without
 * it, cancelling mid-backoff would report only that the run was cancelled and
 * the attempt's actual error — the thing the author is retrying because of —
 * would be gone, which is exactly the swallowing a retry loop is prone to.
 *
 * `onCancelled` fires synchronously when the token is already cancelled, so an
 * already-cancelled run clears the timer and rejects without waiting a tick.
 */
function waitBeforeResend(
  clock: Clock,
  ms: number,
  token: CancellationToken | undefined,
  step: InvokeStep,
  pending: unknown,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const disarm = clock.schedule(ms, () => {
      unsubscribe?.();
      resolve();
    });
    const unsubscribe = token?.onCancelled((reason) => {
      disarm();
      // Released on BOTH paths. The listener is the one thing this holds, and a
      // subscription outliving the wait it belongs to is a leak per re-attempt.
      unsubscribe?.();
      reject(
        new InvokeError(
          ERR_INVOKE_CANCELLED,
          `Step "${stepLabel(step)}": cancelled while waiting to re-attempt` +
            `${reason ? ` (${reason})` : ""}.`,
          { step: stepLabel(step), pendingFailure: describeFailure(pending) },
        ),
      );
    });
  });
}

function describeFailure(err: unknown): { code?: string; message: string } {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  const message = err instanceof Error ? err.message : String(err);
  return { ...(typeof code === "string" ? { code } : {}), message };
}

/**
 * The deprecated `delay` duration string, in milliseconds.
 *
 * Delegates to the SDK's one duration grammar rather than restating it: a second
 * spelling here would accept strings `telo check`'s `pattern` rejects, and the
 * two would drift. A malformed value THROWS — falling back to the default would
 * swallow a typo into a silently different backoff, and the schema's `pattern`
 * means anything reaching this already failed static analysis.
 */
function parseDuration(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const ms = tryParseDurationMs(value);
  if (ms === null) {
    throw new InvokeError(
      "ERR_INVALID_VALUE",
      `Step retry: invalid 'delay' ${JSON.stringify(value)}; use a number with a unit, e.g. ` +
        `"250ms", "2s", "1.5m", "1h" — or the preferred 'initialDelay', in milliseconds.`,
    );
  }
  return ms;
}

async function dispatch(
  raw: unknown,
  inputs: Record<string, unknown>,
  ctx: InvokeStepContext,
  state: InvokeStepState,
): Promise<unknown> {
  let result: unknown;

  // The context this attempt runs under: the step's timeout scope when it
  // declares one, else whatever the composer forwarded. Threaded explicitly
  // rather than installed as ambient because the SDK leaf has no ambient store
  // to install into — that is one runtime's mechanism, and a second-language
  // leaf has no `AsyncLocalStorage`.
  const attemptCtx = state.invokeCtx;
  // What a kernel dispatch carries: the attempt's context with where THIS
  // step's inputs are written, or with none — never an `inputsAt` the context
  // arrived with, which names the call that reached this body. The direct call
  // below gets none: it has no exit to read one at and would hand it on.
  const ownCtx =
    attemptCtx?.inputsAt === undefined && attemptCtx?.calledAt === undefined && attemptCtx?.scopeRun === undefined
      ? attemptCtx
      : deriveContext(attemptCtx!, {});
  // A step inside a scope run says so, by the run's identity, so the run's
  // sensitive values are redacted from the dispatch it issues.
  const scopeRun = state.scope?.runIdentity;
  const dispatchCtx =
    attemptCtx && (state.inputsAt !== undefined || state.calledAt !== undefined || scopeRun !== undefined)
      ? deriveContext(attemptCtx, {
          ...(state.inputsAt === undefined ? {} : { inputsAt: state.inputsAt }),
          ...(state.calledAt === undefined ? {} : { calledAt: state.calledAt }),
          ...(scopeRun === undefined ? {} : { scopeRun }),
        })
      : ownCtx;

  const identity = raw && typeof raw === "object" ? getRefIdentity(raw) : undefined;
  if (identity) {
    // A pre-injected live instance (a `!ref` resolved at Phase 5). Route it
    // through the traced chokepoint using the identity the kernel stamped at
    // creation, so the call is instrumented exactly like a by-name dispatch and
    // the kernel enters it through its role's entry point.
    result = await ctx.invokeResolved(identity.kind, identity.name, raw as ResourceInstance, inputs, dispatchCtx);
  } else if (raw && typeof (raw as Invocable).invoke === "function") {
    // A truly anonymous instance — one a step assembled in code holds — is
    // called directly.
    try {
      result = await (raw as Invocable).invoke(inputs, ownCtx);
    } catch (err) {
      // No dispatch exit saw this call, so a pointer into its inputs would be
      // read by an outer exit against that exit's own inputs.
      strandInputPointer(err);
      throw err;
    }
  } else {
    const ref = referenceIn(raw);
    if (!ref) {
      // An inline declaration reaches here only where nothing extracts one.
      const kind = (raw as { kind?: unknown } | null)?.kind;
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        typeof kind === "string"
          ? `A step's 'invoke' holds an inline declaration of ${kind}, which is not accepted here — ` +
              "declare it as its own resource and reference it with `!ref <name>`."
          : "A step's 'invoke' must be a `!ref` to an executable resource.",
      );
    }
    if (ref.alias && ref.alias !== "Self") {
      // Cross-module exported instance: resolve into the owning import's context and invoke
      // the live instance directly — works whether or not the step runs inside a `with:`
      // scope (a plain `steps` list has no scope, so name lookup in the local context fails).
      // Inside a scope, through it: a `Telo.Import` the scope declares answers
      // first, then the module's imports.
      const instance = state.scope
        ? (state.scope.getInstance(ref.name, ref.alias) as unknown as ResourceInstance)
        : ctx.resolveImportedInstance?.(ref.alias, ref.name);
      if (!instance) {
        throw new Error(
          `Cross-module reference '${ref.alias}.${ref.name}' did not resolve to an exported instance.`,
        );
      }
      result = await ctx.invokeResolved(ref.kind, ref.name, instance, inputs, dispatchCtx);
    } else if (state.scope) {
      const instance = state.scope.getInstance(ref.name) as unknown as ResourceInstance;
      result = await ctx.invokeResolved(ref.kind, ref.name, instance, inputs, dispatchCtx);
    } else {
      result = await ctx.invoke(ref.kind, ref.name, inputs, { ctx: dispatchCtx });
    }
  }
  return result;
}

/** The reference a step's target holds — a resolved reference (the `__ref`
 *  marker) or a `!ref` sentinel, by the rule the kernel applies — or undefined
 *  for anything else, an inline declaration above all. A sentinel names no kind. */
function referenceIn(raw: unknown): { kind: string; name: string; alias?: string } | undefined {
  if (isKindRef(raw)) return raw;
  const sentinel = refSentinelTarget(raw);
  return sentinel && { kind: "", ...sentinel };
}
