/**
 * The step grammar and its execution: `invoke` / `value` / `if` / `while` /
 * `switch` / `try` / `throw` / `rethrow`, the `steps.<name>.result` accumulator, and the
 * nested-scope walk that resolves an inline `invoke:` into a named resource.
 *
 * WHY THE SDK OWNS THIS. The leaf ({@link executeInvokeStep}) has always lived
 * here; everything above it lived in `modules/run` for no reason anyone chose,
 * and that is what made a step body something only `run`'s own kinds could have.
 * `@telorun/sdk` is the single name in the bundle loader's `REALM_COLLAPSE_NAMES`
 * — resolved to the KERNEL's own loaded copy rather than inlined — so it is one
 * version per process whatever anyone pins, and it is reachable from a controller
 * bundle and from the kernel's own boot runner alike. A module library
 * (`exports.code:`) is no longer copied per consumer, but it is still one scope
 * per pinned version, it is outside the seam entirely for an npm-delivered
 * controller, and the kernel cannot reach one at all. For a component whose
 * contract is determinism across a durable run, one implementation is the whole
 * premise.
 *
 * The context is STRUCTURAL ({@link StepEngineContext}), the property the leaf
 * already proved: `ResourceContext` satisfies it, and so does a kernel-side
 * adapter. Nothing here imports the kernel or `run`.
 */

import type { Invocable } from "./capabilities/invokable.js";
import { isCancellationError, type InvokeContext } from "./cancellation.js";
import type { CompiledValue } from "./compiled-value.js";
import {
  decideValue,
  durableHandleOf,
  journalingSuppressed,
  stepPath,
  type DurableBaseline,
  type DurableBaselineFrame,
  type DurableDecisionKind,
} from "./durable-run.js";
import { isSuspension } from "./durable-suspension.js";
import { fileStepResult, stepJournalPath, stepLabel } from "./emitted-step.js";
import { attachRaisedAt } from "./failure-trace.js";
import { InvokeError, isInvokeError } from "./invoke-error.js";
import { executeInvokeStep, type InvokeStep, type InvokeStepContext } from "./invoke-step.js";
import { formatDisplayMessage } from "./display-message.js";
import { jsonPointerSegment } from "./issue-keywords.js";
import { literalStepValue } from "./literal-step-value.js";
import { RuntimeError } from "./types.js";
import { isTextRecord, type TextRecord } from "./text-record.js";
import { predicateResult } from "./step-predicate.js";
import type { KindRef, ScopeContext } from "./ref.js";
import { getRefIdentity } from "./resource-instance.js";

/**
 * What the engine needs beyond the leaf's own contract: turning an inline
 * `invoke: { kind, … }` into a named reference.
 *
 * Widened from {@link InvokeStepContext} rather than replaced, so one interface
 * describes a step site whether or not control flow is involved. Satisfied
 * structurally by `ResourceContext`; a host that composes steps in code supplies
 * its own.
 */
export interface StepEngineContext extends InvokeStepContext {
  ensureKindRef(value: any, resourceName?: string): KindRef;
}

export interface IfStep {
  name: string;
  if: boolean | CompiledValue;
  then: Step[];
  elseif?: Array<{
    if: boolean | CompiledValue;
    then: Step[];
  }>;
  else?: Step[];
}

export interface WhileStep {
  name: string;
  while: boolean | CompiledValue;
  do: Step[];
}

export interface SwitchStep {
  name: string;
  switch: string;
  cases: Record<string, Step[]>;
  default?: Step[];
}

export interface TryStep {
  name: string;
  /** A predicate: a boolean, or the compiled `!cel` expression evaluating to one. */
  when?: boolean | CompiledValue;
  try: Step[];
  catch?: Step[];
  finally?: Step[];
}

export interface ThrowStep {
  name: string;
  throw: {
    code: string;
    /** The developer's message. */
    message?: string;
    /** A text record by the time it is executed — the kernel settles a literal
     *  `Text` into one at creation — or null / absent for none. */
    displayMessage?: TextRecord | null;
    data?: unknown;
  };
}

/** Re-raises the failure the in-scope `error` names, unchanged. */
export interface RethrowStep {
  name: string;
  rethrow: Record<string, never>;
}

export interface ValueStep {
  name: string;
  value: unknown;
}

export type Step =
  | InvokeStep
  | IfStep
  | WhileStep
  | SwitchStep
  | TryStep
  | ThrowStep
  | RethrowStep
  | ValueStep;

/** What the kind owning a durable run hands {@link StepEngine.executeSteps} for
 *  the run's body. */
export interface DurableBody {
  /** The baseline the run resumes from; omitted, the body starts at the top. */
  readonly resume?: DurableBaseline;
}

/** Where a list sits inside a durable body: the frames above it and, while
 *  resuming, the frames still to descend — the first naming a step of this list.
 *  Absent outside a durable body and inside `catch:` / `finally:`. */
interface BodyCursor {
  readonly enclosing: readonly DurableBaselineFrame[];
  readonly resume?: readonly DurableBaselineFrame[];
}

function within(cursor: BodyCursor | undefined, frame: DurableBaselineFrame): BodyCursor | undefined {
  return cursor && { enclosing: [...cursor.enclosing, frame] };
}

const BRANCH_FIELDS: Record<string, readonly string[]> = {
  then: [],
  else: [],
  default: [],
  try: [],
  elseif: ["index"],
  do: ["turn"],
  cases: ["case"],
};

/** A restored baseline's position, refused unless every frame is one this
 *  runtime writes: a later writer may mean something else by a frame it adds. */
function restoredPosition(baseline: DurableBaseline, run: string): readonly DurableBaselineFrame[] {
  const refuse = (why: string) =>
    new InvokeError(
      "ERR_DURABLE_ENTRY_UNDECODABLE",
      `Run '${run}': its baseline cannot be read by this runtime (${why}), so the run cannot resume from it.`,
      { run },
    );
  const extra = Object.keys(baseline).find((key) => key !== "position" && key !== "steps");
  if (extra !== undefined) throw refuse(`it holds an unknown member '${extra}'`);
  const { position, steps } = baseline as { position?: unknown; steps?: unknown };
  if (!steps || typeof steps !== "object" || Array.isArray(steps)) throw refuse("`steps` is not a map");
  if (!Array.isArray(position) || position.length === 0) {
    throw refuse("`position` is not a non-empty list");
  }
  position.forEach((frame: unknown, index) => {
    const last = index === position.length - 1;
    const f = frame as Record<string, unknown> | null;
    if (!f || typeof f !== "object" || typeof f.step !== "string") {
      throw refuse(`frame ${index} names no step`);
    }
    // The last frame is the completed step and carries no branch; every other
    // frame carries exactly its branch's fields.
    const fields =
      f.branch === undefined
        ? last ? [] : undefined
        : !last && typeof f.branch === "string" && Object.hasOwn(BRANCH_FIELDS, f.branch)
          ? BRANCH_FIELDS[f.branch]
          : undefined;
    const keys = Object.keys(f).filter((key) => key !== "step" && key !== "branch");
    const fits =
      fields !== undefined &&
      keys.length === fields.length &&
      fields.every((field) =>
        field === "case" ? typeof f[field] === "string" : Number.isInteger(f[field]) && (f[field] as number) >= 0,
      );
    if (!fits) throw refuse(`frame ${index} is not a position this runtime writes`);
  });
  return position as DurableBaselineFrame[];
}

function positionMismatch(invokeCtx: InvokeContext | undefined, frame: DurableBaselineFrame): InvokeError {
  const run = durableHandleOf(invokeCtx)?.runId ?? "";
  const branch =
    frame.branch === undefined
      ? ""
      : frame.branch === "elseif"
        ? ` (elseif ${frame.index})`
        : frame.branch === "do"
          ? ` (turn ${frame.turn})`
          : frame.branch === "cases"
            ? ` (case '${frame.case}')`
            : ` (${frame.branch})`;
  return new InvokeError(
    "ERR_JOURNAL_ENTRY_MISMATCH",
    `Run '${run}': its baseline records the run at '${frame.step}'${branch}, which this body no ` +
      `longer has. The body changed under a live run; resuming would continue from a position no ` +
      `execution of this body reached.`,
    { run, position: frame },
  );
}

/** Code assigned to any caught failure that is not a structured `InvokeError`.
 *  Guarantees `error.code` is always a non-empty string inside a `catch`, so a
 *  `throw: { code: "${{ error.code }}" }` rethrow can never resolve to null.
 *  The analyzer's throws resolver mirrors this constant. */
export const PLAIN_ERROR_CODE = "INTERNAL_ERROR";

/** The `error` variable a `catch:` / `catches:` branch sees. */
export interface SequenceError {
  message: string;
  code: string;
  /** Null when the failure carries none — never `undefined`, which is no CEL value. */
  data: unknown;
  step: string;
  /** The text a person is shown for the failure; null when it carries none. */
  displayMessage: TextRecord | null;
}

/** The failure each `catch:` branch's `error` was built from, keyed by that
 *  `error` object — what `rethrow:` re-raises and a `throw` records as its
 *  cause. Only the engine's own `catch:` registers one, so `error` in a
 *  `finally:` or a composer's `catches:` names none. */
const caughtFailures = new WeakMap<object, unknown>();

function caughtFailureOf(extraCtx: Record<string, unknown>): { failure: unknown } | undefined {
  const error = extraCtx.error;
  if (!error || typeof error !== "object" || !caughtFailures.has(error)) return undefined;
  return { failure: caughtFailures.get(error) };
}

function isInvokeStep(step: Step): step is InvokeStep {
  return "invoke" in step;
}
function isIfStep(step: Step): step is IfStep {
  return "if" in step;
}
function isWhileStep(step: Step): step is WhileStep {
  return "while" in step;
}
function isSwitchStep(step: Step): step is SwitchStep {
  return "switch" in step;
}
function isTryStep(step: Step): step is TryStep {
  return "try" in step;
}
function isThrowStep(step: Step): step is ThrowStep {
  return "throw" in step;
}
function isRethrowStep(step: Step): step is RethrowStep {
  return "rethrow" in step;
}
function isValueStep(step: Step): step is ValueStep {
  return "value" in step;
}

/**
 * Who is running this body — the two facts the generated name of an inline
 * `invoke:` is built from.
 *
 * Taken as identity rather than as a finished prefix because that name is
 * MANIFEST-VISIBLE topology: it is what `steps.<name>.result`, a trace span and
 * an `ERR_RESOURCE_NOT_FOUND` all print. Every caller used to spell the recipe
 * itself (`` `Iteration${pascalCase(name)}` ``), which is the half of a
 * must-not-fork component that forked anyway — the fifth composer would get the
 * casing subtly wrong, or collide with the fourth.
 */
export interface StepBodyOwner {
  /** The owning kind's `metadata.name`, exactly (`Sequence`, `Iteration`,
   *  `Workflow`). The load pass derives the same value from the definition, so
   *  any other string gives a loaded body's targets different names — and a
   *  target's name is its durable identity. */
  kind: string;
  /** The owning resource's `metadata.name`. */
  resourceName: string;
}

/** Runs a step list against an `extraCtx` CEL scope, owning the full grammar —
 *  `invoke` / `value` / `if` / `while` / `switch` / `try` / `throw` / `rethrow`. A composing
 *  kind injects its own scope variables (`item`, `index`, `iteration`,
 *  `previous`, …) through `extraCtx`; the engine knows none of them. */
export class StepEngine {
  /** Each step's written place in the owning resource's declaration (RFC 6901),
   *  registered by {@link registerWrittenPointers}. */
  private readonly writtenPointers = new WeakMap<Step, string>();
  private readonly registeredLists = new WeakSet<Step[]>();

  constructor(
    private readonly ctx: StepEngineContext,
    private readonly owner: StepBodyOwner,
  ) {}

  /**
   * Turn every inline `invoke:` in a step list into a registered, named resource.
   *
   * A manifest reaches a controller with every inline step target already
   * extracted at load under {@link inlineStepTargetName}, so there each target is
   * a `{kind, name}` reference and `ensureKindRef` returns it unchanged. What this
   * still names is a body assembled at runtime — a template body's children and
   * steps built in code — which never passes through load.
   */
  resolveInvokes(stepList: Step[], path: string[] = ["steps"]): void {
    for (const [index, step] of stepList.entries()) {
      const stepPath = [...path, String(index)];
      if (isInvokeStep(step)) {
        const raw = step.invoke as unknown;
        // A live instance — one the kernel stamped, or an anonymous one a body
        // assembled in code holds — is dispatched as it is.
        const live =
          !!raw && typeof raw === "object" && (getRefIdentity(raw) !== undefined || typeof (raw as Invocable).invoke === "function");
        if (!live) {
          (step as InvokeStep).invoke = this.ctx.ensureKindRef(
            raw as any,
            this.inlineInvokeResourceName(stepLabel(step), stepPath),
          ) as KindRef<Invocable>;
        }
      }
      if (isIfStep(step)) {
        this.resolveInvokes(step.then, [...stepPath, "then"]);
        if (step.elseif) {
          for (const [elseifIndex, branch] of step.elseif.entries()) {
            this.resolveInvokes(branch.then, [...stepPath, "elseif", String(elseifIndex), "then"]);
          }
        }
        if (step.else) this.resolveInvokes(step.else, [...stepPath, "else"]);
      }
      if (isWhileStep(step)) this.resolveInvokes(step.do, [...stepPath, "do"]);
      if (isSwitchStep(step)) {
        for (const [caseName, branch] of Object.entries(step.cases)) {
          this.resolveInvokes(branch, [...stepPath, "cases", caseName]);
        }
        if (step.default) this.resolveInvokes(step.default, [...stepPath, "default"]);
      }
      if (isTryStep(step)) {
        this.resolveInvokes(step.try, [...stepPath, "try"]);
        if (step.catch) this.resolveInvokes(step.catch, [...stepPath, "catch"]);
        if (step.finally) this.resolveInvokes(step.finally, [...stepPath, "finally"]);
      }
    }
  }

  /** Record where every step of `stepList`, at any depth, is written — once per
   *  list, through the branches {@link resolveInvokes} walks. */
  private registerWrittenPointers(stepList: Step[], pointer: string): void {
    if (this.registeredLists.has(stepList)) return;
    this.registeredLists.add(stepList);
    for (const [index, step] of stepList.entries()) {
      const here = `${pointer}/${index}`;
      this.writtenPointers.set(step, here);
      if (isIfStep(step)) {
        this.registerWrittenPointers(step.then, `${here}/then`);
        if (step.elseif) {
          for (const [elseifIndex, branch] of step.elseif.entries()) {
            this.registerWrittenPointers(branch.then, `${here}/elseif/${elseifIndex}/then`);
          }
        }
        if (step.else) this.registerWrittenPointers(step.else, `${here}/else`);
      }
      if (isWhileStep(step)) this.registerWrittenPointers(step.do, `${here}/do`);
      if (isSwitchStep(step)) {
        for (const [caseName, branch] of Object.entries(step.cases)) {
          this.registerWrittenPointers(branch, `${here}/cases/${jsonPointerSegment(caseName)}`);
        }
        if (step.default) this.registerWrittenPointers(step.default, `${here}/default`);
      }
      if (isTryStep(step)) {
        this.registerWrittenPointers(step.try, `${here}/try`);
        if (step.catch) this.registerWrittenPointers(step.catch, `${here}/catch`);
        if (step.finally) this.registerWrittenPointers(step.finally, `${here}/finally`);
      }
    }
  }

  private inlineInvokeResourceName(stepName: string, stepPath: string[]): string {
    return inlineStepTargetName(this.owner, stepPath, stepName);
  }

  /**
   * @param path Journal key prefix for this list — see {@link stepPath}. A
   *   composer that repeats a body (an iteration element, a loop turn) qualifies
   *   it with the index, which is what makes each repetition an independently
   *   resumable subtree. Omitted, it is derived from the ambient step path, so a
   *   NESTED body nests its keys instead of restarting at the root — see
   *   {@link baseStepPath}.
   * @param pointer Where `stepList` is written in the owning resource's
   *   declaration, as an RFC 6901 pointer (`/steps`). Given, every step's
   *   dispatch carries where its `inputs:` are written (`inputsAt`); omitted,
   *   none does — so a caller whose list is not its resource's own written field
   *   omits it rather than guess.
   * @param durableBody Given only by the kind that owns a durable run, for the
   *   run's body: its step boundaries — through `if` / `elseif` / `else` /
   *   `switch` / `try` / `while` branches, never into a dispatched body or a
   *   `catch:` / `finally:` — are where the handle may take a baseline, and
   *   `resume` starts the body at one (spec §5.2).
   */
  async executeSteps(
    stepList: Step[],
    steps: Record<string, unknown>,
    scope: ScopeContext | undefined,
    extraCtx: Record<string, unknown>,
    invokeCtx?: InvokeContext,
    path?: string,
    pointer?: string,
    durableBody?: DurableBody,
  ): Promise<void> {
    if (pointer !== undefined) this.registerWrittenPointers(stepList, pointer);
    const base = path ?? baseStepPath(invokeCtx);
    let cursor: BodyCursor | undefined;
    if (durableBody?.resume) {
      const run = durableHandleOf(invokeCtx)?.runId ?? "";
      cursor = { enclosing: [], resume: restoredPosition(durableBody.resume, run) };
      Object.assign(steps, durableBody.resume.steps);
    } else if (durableBody) {
      cursor = { enclosing: [] };
    }
    await this.runList(stepList, steps, scope, extraCtx, invokeCtx, base, cursor);
  }

  /**
   * Run one list. Under a {@link BodyCursor} it first descends to where a
   * resumed run stood, then offers the handle a baseline after every step.
   */
  private async runList(
    stepList: Step[],
    steps: Record<string, unknown>,
    scope: ScopeContext | undefined,
    extraCtx: Record<string, unknown>,
    invokeCtx: InvokeContext | undefined,
    base: string,
    cursor: BodyCursor | undefined,
  ): Promise<void> {
    let next = 0;
    if (cursor?.resume) {
      const [head, ...rest] = cursor.resume;
      const index = stepList.findIndex((step) => this.pathOf(base, step) === head!.step);
      if (index < 0) throw positionMismatch(invokeCtx, head!);
      const step = stepList[index]!;
      if (rest.length > 0) {
        await this.executeStep(step, steps, scope, extraCtx, invokeCtx, head!.step, cursor);
        await this.offerBaseline(invokeCtx, steps, cursor.enclosing, head!.step);
      }
      next = index + 1;
    }
    const here = cursor && { enclosing: cursor.enclosing };
    for (let index = next; index < stepList.length; index++) {
      const step = stepList[index]!;
      const path = this.pathOf(base, step);
      await this.executeStep(step, steps, scope, extraCtx, invokeCtx, path, here);
      if (here) await this.offerBaseline(invokeCtx, steps, here.enclosing, path);
    }
  }

  /** Ask the run handle whether a baseline is due after the step at `completed`,
   *  and hand it the position and `steps` map when one is. */
  private async offerBaseline(
    invokeCtx: InvokeContext | undefined,
    steps: Record<string, unknown>,
    enclosing: readonly DurableBaselineFrame[],
    completed: string,
  ): Promise<void> {
    const handle = durableHandleOf(invokeCtx);
    if (!handle?.baseline || journalingSuppressed(this.ctx, invokeCtx, handle)) return;
    const written = handle.baseline(
      () => ({
        position: [...enclosing, { step: completed }],
        steps,
      }),
      completed,
    );
    if (written) await written;
  }

  /**
   * The journal key of one step.
   *
   * Composed from the WRITTEN structure — the enclosing list's path plus this
   * step's own name — never from execution order. A per-run call ordinal would
   * be simpler and is wrong: two branches of a concurrent fan-out interleave
   * their dispatches, so an ordinal numbers them differently on every run while
   * these paths stay fixed.
   */
  private pathOf(path: string, step: Step): string {
    // A step with no identity is refused rather than defaulted. The shared
    // `Step` schema requires a `name` or a template repeat's `__emitted`, so a
    // manifest cannot reach this — but a caller assembling steps in code can,
    // and an empty segment would give two such steps ONE journal key, where
    // first-writer-wins hands the second the first's result. Silent, and
    // indistinguishable from a correct replay.
    const here = stepJournalPath(path, step);
    if (here === undefined) {
      throw new InvokeError(
        "ERR_STEP_NAME_REQUIRED",
        `A step at '${path}' has neither a name nor the identity a template repeat gives the ` +
          `steps it emits. The identity is what keys the step in the run's record, so two ` +
          `steps without one would share one key and the second would be handed the first's result.`,
        { path },
      );
    }
    return here;
  }

  /**
   * Evaluate a control-flow decision, journaling it when a run is durable.
   *
   * EVERY decision goes through here, which is the closure property the whole
   * design rests on: a predicate, a loop condition and a switch key are all read
   * from a CEL scope carrying live readings, so re-deriving one in a fresh
   * process can send the replay down a different branch than the run took —
   * silently, because the journal would then hand back a recorded result under a
   * key the run reached for a different reason.
   *
   * Delegated to the shared {@link decideValue}, which a composer driving its own
   * body reaches for the decisions the engine never sees — an iteration's
   * collection, a loop's per-turn condition.
   */
  private decide<T>(
    invokeCtx: InvokeContext | undefined,
    path: string,
    kind: DurableDecisionKind,
    compute: () => T,
  ): Promise<T> {
    return decideValue(this.ctx, invokeCtx, path, kind, compute);
  }

  /** @param cursor Present inside a durable body; while resuming, its first
   *   frame is this step's own. */
  private async executeStep(
    step: Step,
    steps: Record<string, unknown>,
    scope: ScopeContext | undefined,
    extraCtx: Record<string, unknown>,
    invokeCtx: InvokeContext | undefined,
    here: string,
    cursor: BodyCursor | undefined,
  ): Promise<void> {
    if (cursor?.resume && !(isIfStep(step) || isWhileStep(step) || isSwitchStep(step) || isTryStep(step))) {
      throw positionMismatch(invokeCtx, cursor.resume[0]!);
    }
    if (isInvokeStep(step)) {
      const written = this.writtenPointers.get(step);
      await executeInvokeStep(step, this.ctx, {
        steps,
        scope,
        cel: extraCtx,
        invokeCtx,
        journalPath: here,
        ...(written === undefined ? {} : { inputsAt: `${written}/inputs`, calledAt: written }),
      });
    }
    else if (isIfStep(step))
      await this.executeIfStep(step, steps, scope, extraCtx, invokeCtx, here, cursor);
    else if (isWhileStep(step))
      await this.executeWhileStep(step, steps, scope, extraCtx, invokeCtx, here, cursor);
    else if (isSwitchStep(step))
      await this.executeSwitchStep(step, steps, scope, extraCtx, invokeCtx, here, cursor);
    else if (isTryStep(step))
      await this.executeTryStep(step, steps, scope, extraCtx, invokeCtx, here, cursor);
    else if (isThrowStep(step)) this.executeThrowStep(step, steps, extraCtx, this.writtenPointers.get(step));
    else if (isRethrowStep(step)) this.executeRethrowStep(step, extraCtx);
    else if (isValueStep(step)) await this.executeValueStep(step, steps, extraCtx, invokeCtx, here);
    else throw new Error(`Step "${(step as Step).name}" has no recognized type key`);
  }

  private async executeIfStep(
    step: IfStep,
    steps: Record<string, unknown>,
    scope: ScopeContext | undefined,
    extraCtx: Record<string, unknown>,
    invokeCtx: InvokeContext | undefined,
    path: string,
    cursor: BodyCursor | undefined,
  ): Promise<void> {
    const own = cursor?.resume?.[0];
    if (own) {
      // Resuming inside a branch: the predicate that chose it was replaced by
      // the baseline, which is the record that the run took it.
      const rest = cursor!.resume!.slice(1);
      const inside = { enclosing: [...cursor!.enclosing, own], resume: rest };
      if (own.branch === "then") {
        return this.runList(step.then, steps, scope, extraCtx, invokeCtx, stepPath(path, "then"), inside);
      }
      const branch = own.branch === "elseif" ? step.elseif?.[own.index] : undefined;
      if (own.branch === "elseif" && branch) {
        const branchPath = stepPath(path, "elseif", own.index, "then");
        return this.runList(branch.then, steps, scope, extraCtx, invokeCtx, branchPath, inside);
      }
      if (own.branch === "else" && step.else) {
        return this.runList(step.else, steps, scope, extraCtx, invokeCtx, stepPath(path, "else"), inside);
      }
      throw positionMismatch(invokeCtx, own);
    }

    // Each predicate is journaled under its own key, so replay takes the branch
    // the RUN took rather than the branch the predicate would evaluate to now.
    if (await this.decide(invokeCtx, stepPath(path, "if"), "predicate", () =>
      predicateResult(this.ctx.expandValue(step.if, { steps, ...extraCtx }), stepPath(path, "if")),
    )) {
      await this.runList(
        step.then,
        steps,
        scope,
        extraCtx,
        invokeCtx,
        stepPath(path, "then"),
        within(cursor, { step: path, branch: "then" }),
      );
      return;
    }

    if (step.elseif) {
      for (const [index, branch] of step.elseif.entries()) {
        if (await this.decide(invokeCtx, stepPath(path, "elseif", index), "predicate", () =>
          predicateResult(
            this.ctx.expandValue(branch.if, { steps, ...extraCtx }),
            stepPath(path, "elseif", index, "if"),
          ),
        )) {
          await this.runList(
            branch.then,
            steps,
            scope,
            extraCtx,
            invokeCtx,
            stepPath(path, "elseif", index, "then"),
            within(cursor, { step: path, branch: "elseif", index }),
          );
          return;
        }
      }
    }

    if (step.else) {
      await this.runList(
        step.else,
        steps,
        scope,
        extraCtx,
        invokeCtx,
        stepPath(path, "else"),
        within(cursor, { step: path, branch: "else" }),
      );
    }
  }

  private async executeWhileStep(
    step: WhileStep,
    steps: Record<string, unknown>,
    scope: ScopeContext | undefined,
    extraCtx: Record<string, unknown>,
    invokeCtx: InvokeContext | undefined,
    path: string,
    cursor: BodyCursor | undefined,
  ): Promise<void> {
    let turn = 0;
    const own = cursor?.resume?.[0];
    if (own) {
      // Resuming inside a turn: finish it, then test the condition for the next
      // one as the run would have.
      if (own.branch !== "do") throw positionMismatch(invokeCtx, own);
      await this.runList(step.do, steps, scope, extraCtx, invokeCtx, stepPath(path, "do", own.turn), {
        enclosing: [...cursor!.enclosing, own],
        resume: cursor!.resume!.slice(1),
      });
      turn = own.turn + 1;
    }
    // The turn index qualifies both the condition's key and the body's, so each
    // turn is an independently resumable subtree and a resume re-enters the turn
    // it stopped in rather than restarting the loop.
    for (; ; turn++) {
      const go = await this.decide(invokeCtx, stepPath(path, "while", turn), "condition", () =>
        predicateResult(this.ctx.expandValue(step.while, { steps, ...extraCtx }), stepPath(path, "while")),
      );
      if (!go) return;
      await this.runList(
        step.do,
        steps,
        scope,
        extraCtx,
        invokeCtx,
        stepPath(path, "do", turn),
        within(cursor, { step: path, branch: "do", turn }),
      );
    }
  }

  private async executeSwitchStep(
    step: SwitchStep,
    steps: Record<string, unknown>,
    scope: ScopeContext | undefined,
    extraCtx: Record<string, unknown>,
    invokeCtx: InvokeContext | undefined,
    path: string,
    cursor: BodyCursor | undefined,
  ): Promise<void> {
    const own = cursor?.resume?.[0];
    if (own) {
      const inside = { enclosing: [...cursor!.enclosing, own], resume: cursor!.resume!.slice(1) };
      if (own.branch === "cases" && Object.prototype.hasOwnProperty.call(step.cases, own.case)) {
        const branchPath = stepPath(path, "cases", own.case);
        return this.runList(step.cases[own.case]!, steps, scope, extraCtx, invokeCtx, branchPath, inside);
      }
      if (own.branch === "default" && step.default) {
        const branchPath = stepPath(path, "default");
        return this.runList(step.default, steps, scope, extraCtx, invokeCtx, branchPath, inside);
      }
      throw positionMismatch(invokeCtx, own);
    }
    const key = String(
      await this.decide(invokeCtx, stepPath(path, "switch"), "switch", () =>
        this.ctx.expandValue(step.switch, { steps, ...extraCtx }),
      ),
    );
    if (Object.prototype.hasOwnProperty.call(step.cases, key)) {
      await this.runList(
        step.cases[key]!,
        steps,
        scope,
        extraCtx,
        invokeCtx,
        stepPath(path, "cases", key),
        within(cursor, { step: path, branch: "cases", case: key }),
      );
    } else if (step.default) {
      await this.runList(
        step.default,
        steps,
        scope,
        extraCtx,
        invokeCtx,
        stepPath(path, "default"),
        within(cursor, { step: path, branch: "default" }),
      );
    } else {
      throw new Error(`Switch step "${stepLabel(step)}": no matching case for "${key}" and no default`);
    }
  }

  /** A pure step: expand the expression in the step scope and publish it as
   *  `steps.<name>.result`, the same shape an invoke step records — so a
   *  downstream step cannot tell how the value was produced. A number written
   *  literally reads as CEL would read it (`literalStepValue`). Nothing is
   *  dispatched, so there is no span and no topology edge. */
  private async executeValueStep(
    step: ValueStep,
    steps: Record<string, unknown>,
    extraCtx: Record<string, unknown>,
    invokeCtx?: InvokeContext,
    path = "steps",
  ): Promise<void> {
    try {
      // Journaled like any other decision: a pure step's expression may be
      // impure (`now()`, `uuid()`), and its value becomes `steps.<name>.result`
      // that later steps read — so re-deriving it on replay would change the
      // run's state without any dispatch having differed. This is also what lets
      // a `Durable.Value` work INSIDE a collapsed region: collapse suppresses
      // per-step entries, never a direct decision.
      const result = await this.decide(invokeCtx, path, "value", () =>
        this.ctx.expandValue(literalStepValue(step.value), { steps, ...extraCtx }),
      );
      fileStepResult(steps, step, result);
    } catch (err) {
      // A suspension is not this step's failure — it is the run leaving —
      // so it passes through unattributed rather than being rewritten into an
      // InvokeError a `catches:` list could name.
      if (isSuspension(err)) throw err;
      // Attribute the failure the way every other step branch does — a bare
      // expression error names no step, no resource and no line, which is the
      // one thing a `catch:` and a stack trace both need.
      const failure = toSequenceError(err, stepLabel(step));
      throw new InvokeError(failure.code, `Step "${stepLabel(step)}": ${failure.message}`, {
        step: stepLabel(step),
        data: failure.data,
      });
    }
  }

  private executeThrowStep(
    step: ThrowStep,
    steps: Record<string, unknown>,
    extraCtx: Record<string, unknown>,
    written?: string,
  ): never {
    const cel = { steps, ...extraCtx };
    const expanded = this.ctx.expandValue(step.throw, cel) as {
      code: unknown;
      message?: unknown;
      displayMessage?: unknown;
      data?: unknown;
    };
    const code = expanded?.code;
    if (typeof code !== "string" || code.length === 0) {
      // Structured error (not plain Error) so the failure stays in the InvokeError
      // channel and a route's `catches:` list can still map it. The alternative —
      // a plain Error — would skip catches: entirely and fall through to a 500.
      throw new InvokeError(
        "INVALID_THROW_STEP",
        `throw.code is required and must resolve to a non-empty string (step "${stepLabel(step)}")`,
        { step: stepLabel(step), code },
      );
    }
    const displayMessage = expanded.displayMessage ?? undefined;
    if (displayMessage !== undefined && !isTextRecord(displayMessage)) {
      // The kernel settles a literal `Text` into its record at creation and
      // refuses any other computed value; one reaching here bypassed both.
      throw new RuntimeError(
        "ERR_TEXT_ARGUMENT_COMPUTED",
        `throw.displayMessage of step "${stepLabel(step)}" must be a literal text or the display message of a caught ` +
          `error (\`!cel "error.displayMessage"\`); it holds a value of another kind, so it can be neither ` +
          `checked nor translated.`,
      );
    }
    const message =
      typeof expanded.message === "string"
        ? expanded.message
        : displayMessage
          ? formatDisplayMessage(displayMessage, expanded.data)
          : code;
    const caught = caughtFailureOf(extraCtx);
    const thrown = new InvokeError(code, message, expanded.data, {
      ...(displayMessage ? { displayMessage } : {}),
      ...(caught ? { cause: caught.failure } : {}),
    });
    // A fresh trace: the dispatch exit starts it at this step.
    if (written !== undefined) attachRaisedAt(thrown, written);
    throw thrown;
  }

  private executeRethrowStep(step: RethrowStep, extraCtx: Record<string, unknown>): never {
    const caught = caughtFailureOf(extraCtx);
    if (!caught) {
      throw new RuntimeError(
        "ERR_RETHROW_WITHOUT_CAUGHT_ERROR",
        `Step "${stepLabel(step)}" is a rethrow with no caught failure to re-raise: rethrow is legal only inside a ` +
          `catch: branch, never in finally: or outside a try.`,
      );
    }
    throw caught.failure;
  }

  private async executeTryStep(
    step: TryStep,
    steps: Record<string, unknown>,
    scope: ScopeContext | undefined,
    extraCtx: Record<string, unknown>,
    invokeCtx: InvokeContext | undefined,
    path: string,
    cursor: BodyCursor | undefined,
  ): Promise<void> {
    // Resuming inside `try:` skips the guard the run already passed, and keeps
    // `catch:` / `finally:` around the rest of the branch. Neither of those two
    // carries a cursor: a baseline is never taken inside them.
    const own = cursor?.resume?.[0];
    if (own && own.branch !== "try") throw positionMismatch(invokeCtx, own);
    if (
      !own &&
      step.when !== undefined &&
      !(await this.decide(invokeCtx, stepPath(path, "when"), "predicate", () =>
        predicateResult(this.ctx.expandValue(step.when, { steps, ...extraCtx }), stepPath(path, "when")),
      ))
    ) {
      return;
    }

    let tryFailed = false;
    let tryError: unknown;

    try {
      await this.runList(
        step.try,
        steps,
        scope,
        extraCtx,
        invokeCtx,
        stepPath(path, "try"),
        own
          ? { enclosing: [...cursor!.enclosing, own], resume: cursor!.resume!.slice(1) }
          : within(cursor, { step: path, branch: "try" }),
      );
    } catch (err) {
      // A suspension, and a cancellation of THIS invocation, unwind past `try:`
      // untouched, running neither `catch:` nor `finally:`. A suspension belongs
      // to the workflow that owns the run: absorbing it would turn a park into a
      // completed step and duplicate every effect after it. A live cancellation
      // belongs to whoever cancelled: absorbing it would disguise a step
      // `timeout:` or a stopped run as this body's own failure. The code alone
      // is not enough — an `ERR_INVOKE_CANCELLED` raised while this invocation
      // runs on (a recorded failure re-raised) is data, and is caught.
      if (isSuspension(err)) throw err;
      if (isCancellationError(err) && invokeCtx?.cancellation.isCancelled) throw err;
      tryFailed = true;
      tryError = err;
    }

    if (tryFailed) {
      if (step.catch) {
        const seqErr = toSequenceError(tryError, stepLabel(step));
        caughtFailures.set(seqErr, tryError);
        try {
          await this.executeSteps(
            step.catch,
            steps,
            scope,
            { ...extraCtx, error: seqErr },
            invokeCtx,
            stepPath(path, "catch"),
          );
        } catch (catchErr) {
          if (step.finally) {
            await this.executeSteps(
              step.finally,
              steps,
              scope,
              { ...extraCtx, error: toSequenceError(catchErr, stepLabel(step)) },
              invokeCtx,
              stepPath(path, "finally"),
            );
          }
          throw catchErr;
        }
        if (step.finally) {
          await this.executeSteps(
            step.finally,
            steps,
            scope,
            { ...extraCtx, error: null },
            invokeCtx,
            stepPath(path, "finally"),
          );
        }
      } else {
        if (step.finally) {
          await this.executeSteps(
            step.finally,
            steps,
            scope,
            { ...extraCtx, error: toSequenceError(tryError, stepLabel(step)) },
            invokeCtx,
            stepPath(path, "finally"),
          );
        }
        throw tryError;
      }
    } else if (step.finally) {
      await this.executeSteps(
        step.finally,
        steps,
        scope,
        { ...extraCtx, error: null },
        invokeCtx,
        stepPath(path, "finally"),
      );
    }
  }
}


/**
 * The name an inline step target is registered under: the owner's kind and name,
 * the step's path through the body (`["steps", "1", "then", "0"]`), then the
 * step's own name, each PascalCased and concatenated.
 *
 * ONE rule, because the name is durable identity — a journal records a step's
 * target by kind, name and module, and a replay that reaches a different name
 * refuses the run. The load pass extracts inline targets under it and
 * {@link StepEngine.resolveInvokes} names runtime-assembled ones under it; two
 * spellings would eventually disagree.
 *
 * Only the alphanumeric runs of each segment survive, so the result does not
 * depend on how a caller split the path at punctuation (a case key `v1.0` and
 * the two segments `v1`, `0` name the same step).
 */
export function inlineStepTargetName(
  owner: StepBodyOwner,
  stepPath: readonly string[],
  stepName: string,
): string {
  const path = stepPath.map(pascalCase).join("");
  return `${pascalCase(owner.kind)}${pascalCase(owner.resourceName)}${path}${pascalCase(stepName)}`;
}

/** The casing half of {@link inlineStepTargetName}. Module-private: a bare
 *  `pascalCase` on the SDK's flat surface is a utility nobody should be
 *  reimplementing a name from. */
function pascalCase(s: string): string {
  return s
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join("");
}


/** Normalize any caught failure to the `error` shape a `catch:` branch reads.
 *  Shared with the composers' whole-operation `catches:`, so one caught failure
 *  has one shape wherever it is read. */
export function toSequenceError(err: unknown, stepName: string): SequenceError {
  if (isInvokeError(err)) {
    // InvokeError.code is not validated non-empty at construction, so fall back
    // to PLAIN_ERROR_CODE; message then falls back to the resolved code. Keeps
    // both fields non-empty (see PLAIN_ERROR_CODE).
    const code = err.code || PLAIN_ERROR_CODE;
    // `data` is NULL when the failure carries none, never `undefined`: `undefined` is not a
    // value in the CEL domain, so an entry holding one is dropped from a map built in an
    // expression — `{'data': error.data}` arrived without the key and failed a contract that
    // requires it present and allows null. The replaced engine tolerated `undefined` by
    // rendering it as null, so this restores the shape every `catch:` branch was written
    // against, and `error.data == null` stays the way to ask whether there is any.
    return {
      message: err.message || code,
      code,
      data: err.data ?? null,
      step: stepName,
      displayMessage: err.displayMessage ?? null,
    };
  }
  const message = (err instanceof Error ? err.message : String(err)) || "Unknown error";
  return { message, code: PLAIN_ERROR_CODE, data: null, step: stepName, displayMessage: null };
}

/**
 * Where a step list's journal keys hang from.
 *
 * At the top of a durable run there is no ambient path and the base is `steps`.
 * Inside one, it is the path of the step that dispatched this body — so a nested
 * sequence's `work` becomes `steps/importAll/work` rather than a second
 * `steps/work`, and two nested bodies can no longer collide.
 *
 * The dispatching step's path is used directly rather than with a `steps`
 * segment appended: the parent path already names one dispatch site, and every
 * other segment the grammar produces (`then`, `do[2]`, `cases/x`) is distinct
 * from a step name, so nothing else can generate the same key.
 */
export function baseStepPath(invokeCtx?: InvokeContext): string {
  return invokeCtx?.durablePath ?? "steps";
}

/**
 * The journal prefix for ONE turn of a composer that runs its body repeatedly —
 * an iteration's item, a loop's turn, a projection's element.
 *
 * A composer that runs its body N times and journals every turn under the SAME
 * prefix is not merely imprecise: the journal takes the first writer at a key,
 * so turns 2..N replay turn 1's recorded outcome instead of executing. The work
 * is silently skipped and the run still completes. The engine's own `while`
 * already qualifies each turn this way (`stepPath(path, "do", turn)`); a
 * controller driving the body itself has to do the same, and this is that
 * prefix so the three of them cannot spell it differently.
 *
 * The index is the turn's position, which is stable across a replay because the
 * collection it indexes is derived from values the run has already journaled.
 */
export function turnStepPath(invokeCtx: InvokeContext | undefined, turn: number): string {
  return stepPath(baseStepPath(invokeCtx), turn);
}
