/**
 * The durable-execution replay seam — `kernel/specs/durable-execution.md`.
 *
 * Durable execution is **journal plus deterministic replay**, and Telo can have
 * it because of a property that fell out of `Run.Sequence`'s design: control
 * flow is a finite, DECLARED set of CEL expressions over run state, not
 * arbitrary code. So replay is re-running the step list while returning recorded
 * values instead of computing them. No continuation capture.
 *
 * **What is shared is this narrow seam, not a portable engine vocabulary.** The
 * temptation is to abstract durable execution itself — one surface every backend
 * implements — and it fails the same way twice: the abstraction becomes the
 * union of every engine's lifecycle model (identity policy, schedule overlap,
 * cancel-versus-terminate, deployment pinning), and each backend still loses the
 * half of its own model that did not generalize. Portability is close to
 * worthless here — in-flight runs do not migrate between engines, the
 * configuration shares nothing, and nobody switches durable engines twice.
 *
 * The real constraint is that **the step engine must not fork**. It lives in
 * this package, which every controller bundle resolves to the kernel's own loaded
 * copy rather than inlining, so there is exactly one implementation however many backends exist.
 * What still needs a seam is the other half — *whether and where a step
 * executes* — and that is all this file is.
 *
 * **The kernel is a pure conduit**: it carries the handle on `InvokeContext` and
 * never calls it, which is why the contract lives here rather than in the kernel
 * — the split logging already makes between `Logger` / `RecordBuffer` and the
 * `Telo.LogSink` abstract. The consequence is stated rather than implied: unlike
 * `zones`, this member does NOT cross the ABI, so a second runtime threads a
 * handle it owns.
 */

import type { InvokeContext, ZoneEntry } from "./cancellation.js";
import { indexLiteral } from "./index-path.js";
import { InvokeError, isInvokeError } from "./invoke-error.js";
import { encodeTypedFrame } from "./typed-frame.js";
import { VALUE_TYPES, VALUE_TYPE_BINDINGS } from "./value-type.js";
import type { OpenZoneAttributes, ZoneAttributes } from "./zone-attribute.js";

/**
 * WHERE a step's target is declared, as opposed to which live object it is.
 *
 * This is the part of `step()` that nothing may move later, and it is what keeps
 * the seam from being theatre. A target arrives at the engine as a **live
 * instance** — Phase-5 injection has already replaced the `!ref` sentinel — and
 * instance identity is process-local by construction (`ResourceHandle.ref` is
 * declaration-site *diagnostics*, and there is deliberately no reverse
 * handle→instance mapping). A backend asked to execute a step somewhere else
 * would therefore have nothing to resolve, which would make the remote half
 * unreachable and reduce `step(path, target, inputs)` to lookup-plus-record
 * under a longer name.
 *
 * The three forms follow the three ways a resource is declared, and each is
 * derivable identically by the analyzer and at runtime. The ENCODING — how one
 * is written into bytes that cross a process boundary — is deliberately not
 * fixed here: nothing in this slice sends one anywhere, and a normative format
 * frozen with no consumer is the failure the sequencing rule exists to prevent.
 */
export interface DurableTarget {
  /** Canonical `<module>.<Kind>` of the target. */
  readonly kind: string;
  /** The target's `metadata.name`. Names are dot-free by the reference
   *  grammar's load-bearing invariant, so `(module, name)` is unambiguous. */
  readonly name: string;
  /** Source of the module that DECLARED the target, when known — the half that
   *  disambiguates two libraries each declaring a `store`. */
  readonly module?: string;
  /**
   * The target is declared inside a `with:` scope.
   *
   * Separate from {@link scope} because the two are known at different places: a
   * step engine can see THAT its target came from a scope — it resolved the name
   * there — while the tuple identifying which scope RUN needs the step path the
   * scope was opened at, which a scope handle is built without. Recording only
   * the tuple would make an underivable scope indistinguishable from a
   * module-level target, and that is the one difference that must not be lost:
   * a scoped instance encoded as module-level resolves, at the far end, to a
   * DIFFERENT resource that merely shares its name.
   */
  readonly scoped?: true;
  /** A `with:`-scoped instance: the scope run is what makes it distinct, and
   *  inside a durable run a scope run is opened by a step at a determined path,
   *  so the tuple stays deterministic. */
  readonly scope?: {
    readonly owner: string;
    readonly site: string;
    readonly stepPath: string;
  };
  /** An inline declaration: anonymous in the manifest, not anonymous in the
   *  graph — the call graph already gives one its own node. */
  readonly pointer?: string;
}

/** Why a decision was recorded. Carried for diagnostics and for a backend that
 *  wants to render a run; the engine's own behaviour does not branch on it. */
export type DurableDecisionKind =
  | "inputs"
  | "predicate"
  | "condition"
  | "collection"
  | "switch"
  | "value";

/**
 * The three operations a backend implements, and the middle one is the whole
 * design.
 *
 * A fourth member is a **question, not an operation** ({@link writesInside}), and
 * so, at heart, is the optional {@link baseline}.
 */
export interface DurableRunHandle {
  /** This run's identity, as the backend minted or accepted it. */
  readonly runId: string;

  /**
   * Hand over an effect to be performed: the backend decides **whether**
   * (replay returns the recorded result) and **where** (in process now, or
   * shipped elsewhere and awaited).
   *
   * `execute` performs the in-process dispatch. Passing it is NOT the
   * lookup-plus-record decomposition this seam rejects — there the CALLER
   * performed the effect between two halves of one operation, which silently
   * fixed the step engine and the resource graph in one process. Here the
   * backend decides; `execute` is merely the local capability it may choose to
   * use, and a relocating backend ignores it and ships `target` instead.
   *
   * Wherever a step ends up running, the executing side MUST dispatch through
   * its kernel's invocation chokepoint, so the invocation contract, tracing,
   * zones and observed state hold identically. A backend may move WHERE a step
   * executes; it may not move it outside the runtime's dispatch.
   */
  step(
    path: string,
    target: DurableTarget | undefined,
    inputs: unknown,
    execute: () => Promise<unknown>,
  ): Promise<unknown>;

  /**
   * Record a control-flow decision on first execution and return it verbatim on
   * replay — a resolved input set, a branch predicate, a loop condition, an
   * iteration collection.
   *
   * **This is the load-bearing half.** The tempting claim — "a run's entire
   * mutable state is the `steps` map" — is FALSE: the CEL scope a step's inputs
   * and a branch's predicate evaluate against also carries `resources.<name>`
   * snapshots, `resources.<name>.status` (a live reading, republished on every
   * dispatch BY DESIGN), provider values, variables and secrets. Re-evaluating
   * any of those in a fresh process against freshly-created resources can yield
   * a different answer, and the sharpest case is silent: an iteration whose
   * collection comes from a resource read returns a different order on resume,
   * index N now names a different element, and the journal hands back the
   * recorded result for that path — with the same target, so no mismatch is
   * detectable. Wrong results, no error.
   *
   * Recording the value rather than a digest is deliberate. Digest-and-detect is
   * equally closed for DETECTION and much cheaper, and it is wrong: observed
   * state is *defined* as a live reading, so a run would fail on every resume
   * where the world had moved, which it usually has. That is not durability; it
   * is fragility with good error messages.
   *
   * Replay is then a pure function of `(journal, manifest)` — a CLOSURE
   * property, and closure is what makes this survive an ambient value source
   * added years from now without anyone re-auditing a list.
   */
  decide<T>(path: string, kind: DurableDecisionKind, compute: () => T): Promise<T>;

  /**
   * Suspend the run until a time or a token.
   *
   * **A park is recorded, not merely thrown.** `where` is what makes it
   * recoverable: the step path is where a resume re-enters and where a delivery
   * writes its payload, so a backend that took only `until` could wake a run
   * without knowing what it was waiting at. The parking resource's name rides
   * along for diagnostics, since "run 41 is parked" is not an operator's answer.
   *
   * Called through {@link parkRun}, never directly — the latch that catches a
   * swallowed suspension is set there, so a backend cannot forget it.
   */
  park(
    where: { readonly path: string; readonly resource: string },
    until: { readonly at?: number; readonly token?: string },
  ): Promise<never>;

  /**
   * Does this handle's own recording land inside the given zone's atomicity?
   *
   * A question, not an operation — and it is what lets the step engine stop
   * collapsing an `atomic` zone when collapsing would be pessimistic. A
   * collapsed atomic zone is at-least-once (the whole zone re-runs on resume,
   * because a crash between COMMIT and the journal write leaves work done and
   * unrecorded) and that is unavoidable ONLY while the journal is somewhere
   * else. When the journal writes into the very transaction whose effects it
   * records, COMMIT is atomic over both and the window closes.
   *
   * So the collapse rule reads the attribute correctly rather than overriding
   * it: `atomic` says *effects inside are discarded together*, and collapse
   * follows only when the journal's own writes are NOT among them.
   *
   * Every backend that cannot answer yes returns false and behaves exactly as it
   * would have without the question existing.
   */
  writesInside(zone: ZoneEntry): boolean;

  /**
   * Told when a region was collapsed to one entry, and why.
   *
   * Optional, and a NOTIFICATION rather than a question: the collapse decision
   * is the step engine's, and the handle is being informed so it can report.
   * That reporting is a conformance requirement rather than a nicety — whether a
   * deployment got exactly-once or at-least-once turns on whether the journal's
   * writes land inside the transaction's atomicity, which is a runtime
   * coincidence the manifest cannot show. A durability feature whose guarantee
   * is decided invisibly has to say which way it resolved.
   */
  noteZoneMode?(info: ZoneJournalingMode): void;

  /**
   * Offered at each step boundary of a durable body's own engine where the run
   * could resume from a baseline (spec §5.2) — the question "compact now?".
   *
   * Answers `undefined`, without calling `capture`, when no baseline is due.
   * Otherwise it calls `capture` once, synchronously, and returns a promise that
   * settles once the baseline and the removal of every entry it replaces are
   * written. `completed` is the path of the step that just finished, so the
   * handle can treat everything beneath it as passed. Optional: a handle without
   * it never compacts.
   */
  baseline?(capture: () => DurableBaseline, completed: string): Promise<void> | undefined;
}

/**
 * One level of the position a baseline records, outermost first: the step of
 * that level's list, by its journal path, and — for every level but the last —
 * the branch of it the run is inside. The last frame names the step the run had
 * just completed.
 */
export type DurableBaselineFrame =
  | { readonly step: string; readonly branch?: undefined }
  | { readonly step: string; readonly branch: "then" | "else" | "default" | "try" }
  | { readonly step: string; readonly branch: "elseif"; readonly index: number }
  | { readonly step: string; readonly branch: "do"; readonly turn: number }
  | { readonly step: string; readonly branch: "cases"; readonly case: string };

/**
 * A run's replay-closed state at a step boundary: where it is, and the `steps`
 * map in scope there. Replaces every body entry recorded before it, so a resume
 * starts here instead of at the top.
 */
export interface DurableBaseline {
  readonly position: readonly DurableBaselineFrame[];
  readonly steps: Readonly<Record<string, unknown>>;
}

/**
 * How one region resolved, at the moment it resolved.
 *
 * Both outcomes are reported, not only the collapsed one, and that is the point:
 * `perStep` is the exactly-once regime and it is reached by an ATTESTATION made
 * at runtime, so an operator asking "did this deployment get exactly-once"
 * needs the affirmative answer as much as the negative. One field to filter on
 * (`mode`) rather than the presence or absence of a record.
 */
export interface ZoneJournalingMode {
  /** The providing kind — `Acme.Transaction`, `Acme.Once`. */
  readonly zone: string;
  readonly attribute: "atomic" | "idempotent";
  /** `collapsed`: the region records one entry and re-runs whole on resume.
   *  `perStep`: each step is recorded, and a rollback discards the records with
   *  the effects they describe. */
  readonly mode: "collapsed" | "perStep";
  /** The author's own sentence from the attribute, so the reason an operator
   *  reads is the manifest's rather than a generic one. */
  readonly reason: string;
  /** Why `perStep` was reached. Only `writesInside` today — the handle attested
   *  that its own records land inside this zone's atomicity — and named rather
   *  than implied, so a second attestation route is additive. */
  readonly attestation?: "writesInside";
}

/**
 * The segment an invoke step's `when:` guard is recorded under, beside the step's
 * own path.
 *
 * A body the step dispatches hangs its steps DIRECTLY under that path, so a
 * record keyed by a word — `when` — shares a namespace with a nested step of the
 * same name, and on the first pass that step was handed the guard's value
 * instead of running. `@` is outside the step-name grammar, so no step can spell
 * this segment.
 */
export const GUARD_DECISION_SEGMENT = "@when";

/**
 * Compose a step path — the journal's key, and the reason journaling lives in
 * the step engine at all.
 *
 * A step path is the only naturally deterministic key available, and it survives
 * CONCURRENCY where a per-run call ordinal would not: two branches of a
 * concurrent fan-out interleave their dispatches, so an ordinal would number
 * them differently on every run while their paths stay fixed. It is also what
 * makes each branch of a fan-out an independently resumable subtree.
 *
 * Segments are joined with `/`; a repetition (a loop turn, an iteration element,
 * a step a template repeat emitted for a list element) qualifies its segment
 * with `[index]`, and a step emitted for a map element with its key as a CEL
 * single-quoted literal (`{ key }` → `['nightlyReport']`, the one index-path
 * renderer's text). Both are properties of the WRITTEN structure plus the run's
 * own decisions, never of wall-clock order.
 */
export function stepPath(...segments: (string | number | { readonly key: string })[]): string {
  return segments
    .map((s) => (typeof s === "number" ? `[${s}]` : typeof s === "string" ? s : indexLiteral(s.key)))
    .join("/")
    .replace(/\/\[/g, "[");
}

/** True when a run handle is ambient — the test the step engine makes before it
 *  journals anything, so a non-durable sequence pays nothing. */
export function durableHandleOf(ctx: InvokeContext | undefined): DurableRunHandle | undefined {
  return ctx?.durable;
}

/**
 * What the step engine consults before journaling anything — the collapse rule,
 * read off the ambient zone stack.
 *
 * > A region collapses to one entry when **re-running it is safe** — because its
 * > effects are discarded together, or because re-running is a no-op.
 *
 * The rule has no fields in it, at either end. It used to be a caller-side
 * `checkpoint: collapse` plus a callee-side `requireCheckpoints:` veto, which
 * was wrong four ways at once: a boolean where every neighbouring annotation
 * carries a reason; the opposite polarity from *everything journaled by
 * default*, so forgetting to veto was silent; a veto available only on
 * `Run.Sequence`, leaving a collapsed script or imported invocable unprotected;
 * and a contradiction check to reconcile it with atomicity. Underneath all four,
 * collapse was sold as a cost lever while being a CORRECTNESS decision — it
 * silently converts exactly-once into at-least-once.
 *
 * A region with a property is a zone, so it is declared the way every other
 * region property is. Nothing collapses a sequence because nothing wrapped it.
 */
export function collapsesJournalEntries(
  zones: readonly { kind: string; attributes: ZoneAttributes; entry: ZoneEntry }[],
  handle: DurableRunHandle,
): { collapsed: boolean; resolutions: ZoneJournalingMode[] } {
  // Every region carrying one of the two attributes is resolved and REPORTED,
  // including the ones walked past before a collapsing one was found: a
  // transaction that attested its writes is an exactly-once region whether or
  // not an idempotent zone further out collapses the whole thing, and reporting
  // only the verdict would lose it.
  const resolutions: ZoneJournalingMode[] = [];
  for (const zone of zones) {
    // `idempotent` collapses FULL STOP: there is nothing for the journal to be
    // inside, and re-running is a no-op either way.
    if (zone.attributes.idempotent) {
      resolutions.push({
        zone: zone.kind,
        attribute: "idempotent",
        mode: "collapsed",
        reason: zone.attributes.idempotent,
      });
      return { collapsed: true, resolutions };
    }
    // `atomic` collapses UNLESS the handle attests its own writes land inside
    // that atomicity. This is not an override of the attribute; it is the
    // attribute read correctly — *effects inside are discarded together*, so
    // collapse follows only when the journal's writes are not among them. When
    // they are, per-step journaling is consistent by construction AND strictly
    // better: finer replay granularity, and no re-running a committed
    // transaction.
    if (zone.attributes.atomic) {
      if (handle.writesInside(zone.entry)) {
        resolutions.push({
          zone: zone.kind,
          attribute: "atomic",
          mode: "perStep",
          reason: zone.attributes.atomic,
          attestation: "writesInside",
        });
        continue;
      }
      resolutions.push({
        zone: zone.kind,
        attribute: "atomic",
        mode: "collapsed",
        reason: zone.attributes.atomic,
      });
      return { collapsed: true, resolutions };
    }
  }
  return { collapsed: false, resolutions };
}

/** The zone-reading half of a step context — declared here so both the leaf and
 *  the engine read the collapse rule through one signature. */
export interface ZoneReadingContext {
  zoneAttributes?(ctx?: InvokeContext): readonly OpenZoneAttributes[];
}

/**
 * Should the step engine record nothing of its own right here?
 *
 * True inside a collapsed region, where per-step entries would describe work
 * that is about to happen again — the region re-runs whole on resume, which is
 * exactly what its author's attribute claims is safe.
 *
 * A host with no zone machinery reads as "no zone open", which journals MORE
 * rather than less: the safe direction, since an unjournaled effect re-executes
 * silently while a redundant entry costs a write.
 */
export function journalingSuppressed(
  ctx: ZoneReadingContext,
  invokeCtx: InvokeContext | undefined,
  handle: DurableRunHandle,
): boolean {
  const zones = ctx.zoneAttributes?.(invokeCtx);
  if (!zones || zones.length === 0) return false;
  const verdict = collapsesJournalEntries(zones, handle);
  for (const resolution of verdict.resolutions) handle.noteZoneMode?.(resolution);
  return verdict.collapsed;
}

/**
 * Evaluate a control-flow decision, recording it when a run is durable.
 *
 * ONE function, because the set of decision points is closed by the grammar and
 * a composer that spells the lookup itself is a member of that set nobody can
 * see. The step engine's own `if` / `while` / `switch` / `value` go through here,
 * and so does a composer that DRIVES its own body — `Run.Iteration`'s collection,
 * `Run.Loop`'s per-turn condition — which the engine never sees: the composer
 * evaluates them before it hands a step list over, so they are decision points
 * the engine cannot reach on its behalf.
 *
 * Outside a durable run it is `compute()` and nothing else, so a composer pays
 * nothing for being journalable. Inside a COLLAPSED region it is also
 * `compute()`: the region re-runs whole on resume, which is exactly what its
 * author's attribute claims is safe.
 */
export async function decideValue<T>(
  ctx: ZoneReadingContext,
  invokeCtx: InvokeContext | undefined,
  path: string,
  kind: DurableDecisionKind,
  compute: () => T,
): Promise<T> {
  const handle = durableHandleOf(invokeCtx);
  if (!handle || journalingSuppressed(ctx, invokeCtx, handle)) return compute();
  return handle.decide(path, kind, compute);
}

/**
 * Reject a value that cannot survive being recorded and read back **as the value
 * it was**, CEL type included.
 *
 * **`JSON.stringify` is not the test, and believing it was left the gate open
 * twice.** A live handle has no enumerable state, so `JSON.stringify(stream)`
 * returns `{}` and throws nothing — the one case the spec names first would have
 * been recorded as an empty object and replayed as one. And every value carrying
 * a `toJSON` stringifies happily while reading back as something else: a class
 * instance returns as a plain object, so a run that recorded one replays against
 * a value of a different type with nothing reported anywhere. The static half is
 * deliberately only a warning ("the runtime is the gate"), so a gate that cannot
 * see a case leaves it unenforced end to end.
 *
 * So the test is the TYPED FRAME (spec §6.1), the one codec every internal
 * durable boundary writes through: encodable means the value is in the CEL value
 * domain and reads back one-to-one. The frame's own refusal carries the JSON
 * Pointer of the offending node INSIDE the value, which is re-raised here beside
 * the step path — the two answer different questions ("which step" and "which
 * field of what it produced") and a reader needs both.
 *
 * A live value is still detected first, and structurally, by the value-type
 * vocabulary's own binding table: an entry declaring `live: true` names a
 * binding, and the host's table maps that binding to the constructor an
 * assertion tests against. No type name is written here, so a live type added
 * later is covered by its entry alone — the same reason the static rule reads
 * the `live` field rather than naming `Telo.Stream`. The frame would refuse a
 * stream too, as an instance of a class that is not a CEL value; what the
 * dedicated check adds is the one message that says *why* a handle cannot be
 * recorded and what to do instead.
 *
 * Lives in the SDK rather than in a backend because it is a property of the
 * CONTRACT (spec §6), not of one journal: a backend that skipped it would be
 * non-conforming in a way nothing else could catch.
 *
 * Returns the frame text it had to produce to decide, so a backend writing the
 * value down records THAT rather than encoding the same value a second time;
 * `undefined` when there is no value to record.
 */
export function assertJournalable(
  value: unknown,
  where: { run: string; path: string },
): string | undefined {
  // A step whose target returned nothing has NO value to record, and that is a
  // property of the entry rather than of a value: the frame refuses a bare
  // `undefined` by design, because `undefined` is not a CEL value and a codec
  // that invented a form for it would no longer be one-to-one. The entry simply
  // carries no value, and replays as `undefined`.
  if (value === undefined) return undefined;
  const live = findLiveValue(value, new Set());
  if (live) {
    throw new InvokeError(
      "ERR_DURABLE_UNJOURNALABLE_VALUE",
      `Run '${where.run}': the value produced at '${where.path}' contains a ${live} handle, ` +
        `which cannot be recorded. A live value is produced by CONSUMING it, so it exists ` +
        `exactly once and a record of it would be a record of nothing — a replay would hand ` +
        `the next step an empty value instead of the data. Read what you need out of it ` +
        `inside the step and return that, or move the streaming work outside the durable body.`,
      { run: where.run, path: where.path, valueType: live },
    );
  }
  try {
    return encodeTypedFrame(value);
  } catch (err) {
    const valuePath = isInvokeError(err)
      ? ((err.data as { path?: unknown } | undefined)?.path as string | undefined)
      : undefined;
    throw new InvokeError(
      "ERR_DURABLE_UNJOURNALABLE_VALUE",
      `Run '${where.run}': the value produced at '${where.path}' cannot be recorded ` +
        `(${(err as Error).message}). A durable step's result and every decision it reaches ` +
        `must survive being written and read back as the same value, CEL type included.`,
      { run: where.run, path: where.path, ...(valuePath === undefined ? {} : { valuePath }) },
      { cause: err },
    );
  }
}

/** The name of the first live value type found anywhere in `value`, or
 *  undefined. Walks plain containers only — a class instance that is not a live
 *  type is left to the serializer to judge, since `toJSON` may well make it
 *  recordable. */
function findLiveValue(value: unknown, seen: Set<object>): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);

  for (const entry of VALUE_TYPES.values()) {
    if (!entry.live || !entry.binding) continue;
    const binding = VALUE_TYPE_BINDINGS[entry.binding];
    if (binding?.holds(value)) return entry.name;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findLiveValue(item, seen);
      if (found) return found;
    }
    return undefined;
  }
  // Only plain objects are descended into: walking an arbitrary instance's
  // fields would report a live handle a `toJSON` was about to drop anyway.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  for (const item of Object.values(value as Record<string, unknown>)) {
    const found = findLiveValue(item, seen);
    if (found) return found;
  }
  return undefined;
}
