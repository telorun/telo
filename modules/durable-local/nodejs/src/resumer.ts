/**
 * `DurableLocal.Resumer` — the recovery and wake path, and NOT the scheduler.
 *
 * A start does its own first execution in the process that received it, so this
 * does not balance starts across workers; it picks up runs whose process died.
 * The trade is recorded rather than hidden: routing every start through this
 * poll interval would put seconds of latency on a request-triggered run for no
 * gain in recovery, since admitting before dispatch already makes an in-between
 * crash recoverable.
 *
 * Resuming is not a second code path. It calls the workflow's own `execute`,
 * because continuing an interrupted run and starting a fresh one are the SAME
 * operation — replay is what a resume IS. Two implementations here would be two
 * behaviours to keep agreeing, and the one that ran rarely would be the one that
 * drifted.
 */
import {
  SEVERITY,
  isSuspension,
  durationMs,
  timestampMillis,
  type EffectChain,
  type ResourceContext,
  type ResourceManifest,
} from "@telorun/sdk";
import { recordedRunInputs } from "./journal-codec.js";
import type { DurableJournal } from "./journal.js";
import type { WorkflowController } from "./workflow.js";

interface ResumerManifest extends ResourceManifest {
  workflow: unknown;
  interval?: unknown;
}

/** How often a resumer sweeps when `interval` is omitted. */
const DEFAULT_INTERVAL_MS = 5_000;

/** How long a poller owns a run it claimed. Bounded so a poller that dies frees
 *  the run rather than wedging it — the same self-healing shape a lease has, and
 *  for the same reason. */
const CLAIM_TTL_MS = 60_000;

/** One pass at a time, so a slow batch cannot overlap itself into two pollers
 *  racing for the same runs inside one process. */
const BATCH = 10;

/** Finished runs purged per sweep, so a large backlog drains over several passes
 *  rather than holding one sweep (and its timer slot) for as long as it takes. */
const PURGE_BATCH = 100;

/** A run this process cannot READ: written by a newer codec, or holding a frame
 *  that does not decode. Retrying it changes nothing until the runtime or the
 *  journal does. */
const UNREADABLE_RUN_CODES = new Set(["ERR_DURABLE_ENTRY_UNDECODABLE", "ERR_DURABLE_JOURNAL_CORRUPT"]);

/** What a journal offers when its store can push. Structural, and OPTIONAL by
 *  design: a wake makes recovery prompt, the interval is what makes it certain,
 *  so a journal without one is slower and never wrong. */
interface WakingJournal {
  onWake(handler: (run: string) => void): Promise<() => Promise<void>>;
}

function canWake(journal: unknown): journal is WakingJournal {
  return typeof (journal as Partial<WakingJournal>).onWake === "function";
}

export class ResumerController {
  #sweeping = false;
  readonly #holder = crypto.randomUUID();
  /** Runs this resumer found it cannot read. Skipped rather than claimed again,
   *  so a newer worker sharing the journal can take one once the first claim
   *  lapses, and reported once rather than on every sweep. */
  readonly #unreadable = new Set<string>();

  readonly intervalMs: number;

  constructor(
    private readonly resource: ResumerManifest,
    private readonly ctx: ResourceContext,
  ) {
    const ms = resource.interval === undefined ? DEFAULT_INTERVAL_MS : durationMs(resource.interval);
    if (ms === undefined) {
      throw new Error(
        `DurableLocal.Resumer "${String(resource.metadata.name)}": 'interval' must be a duration`,
      );
    }
    this.intervalMs = ms;
  }

  async run(): Promise<EffectChain<unknown>> {
    const interval = this.intervalMs;
    // A store that can push gets to: a delivery that wakes a run should be
    // picked up now rather than at the next tick. It SUPPLEMENTS the interval
    // and never replaces it — a missed notification (a dropped connection, a
    // process that was not listening yet) is invisible by nature, so the poll
    // stays the guarantee and this is only the latency.
    const journal = this.workflow().journal();

    return this.ctx
      // A service that is polling holds the kernel: an app whose only job is to
      // recover interrupted runs is not finished when its targets return.
      .effect("kernel hold", async () => ({
        result: undefined,
        inverse: this.ctx.acquireHold("resuming interrupted durable runs"),
      }))
      .effect("sweep timer", async () => {
        // The next sweep is pending work on the kernel's clock: it keeps the process up.
        let disarm = () => {};
        const arm = () => {
          disarm = this.ctx.clock.schedule(interval, () => {
            arm();
            void this.sweep();
          });
        };
        arm();
        return { result: undefined, inverse: () => disarm() };
      })
      .effect("wake subscription", async () => {
        // A journal that cannot push subscribes to nothing, so there is nothing
        // to unsubscribe — stated by omitting the inverse rather than by a no-op
        // closure that would read as an oversight.
        if (!canWake(journal)) return { result: undefined };
        return { result: undefined, inverse: await journal.onWake(() => void this.sweep()) };
      })
      .effect("initial sweep", async () => {
        // One pass immediately, so a restart recovers without waiting out an
        // interval it has no reason to. A sweep allocates nothing: it is a step
        // for its ORDER — after the timer is armed and the subscription is live.
        await this.sweep();
        return { result: undefined };
      });
  }

  private async sweep(): Promise<void> {
    if (this.#sweeping) return;
    this.#sweeping = true;
    try {
      const workflow = this.workflow();
      const journal = workflow.journal();
      // Asked for as many more as it skips, so unreadable runs cannot fill a batch
      // and starve the runs behind them.
      for (const run of await journal.dueRuns(timestampMillis(this.ctx.now()), BATCH + this.#unreadable.size)) {
        if (this.#unreadable.has(run)) continue;
        // Claim before continuing, so several pollers against one store do not
        // both resume the same run and duplicate every unrecorded effect in it.
        if (!(await journal.claimRun(run, this.#holder, CLAIM_TTL_MS))) continue;
        try {
          // A SCHEDULED run has never executed, so there is no journaled inputs
          // decision to replay and no caller to derive one from — what it was
          // scheduled with is the only source. A resumed run ignores this: its
          // inputs were recorded on the first pass and `decide` hands them back.
          const record = await journal.readRun(run);
          const scheduled = record ? recordedRunInputs(record) : {};
          // Renewed under THIS poller's holder, which is the one that took the
          // claim — renewing as the workflow would fail and the run would be
          // taken out from under a body still executing it.
          await workflow.execute(
            run,
            journal,
            { inputs: scheduled.value ?? {} },
            undefined,
            this.#holder,
          );
          this.ctx.log.info("Resumed an interrupted run", { "durable.run": run });
        } catch (err) {
          // A run that parked again is working exactly as intended — it moved
          // forward and is now waiting on the next thing. Reporting it as a
          // failure would fill an operator's log with successful waits.
          if (isSuspension(err)) continue;
          const code = (err as { code?: unknown }).code;
          if (typeof code === "string" && UNREADABLE_RUN_CODES.has(code)) {
            // Nothing settled it: the record could not be read, so the body never
            // ran. It stays `running` for a runtime that can read it; this
            // process's claim lapses at its TTL.
            this.#unreadable.add(run);
            this.ctx.log.error("Cannot read an interrupted run; this resumer skips it from now on", {
              "durable.run": run,
              "error.code": code,
              "error.message": (err as Error).message,
            });
            continue;
          }
          // A failure the body raised is settled `failed` by `execute`, and a
          // cancellation leaves the run `running` for the next resume. Either way
          // it is reported and the sweep continues — one bad run must not stop
          // recovery of the others.
          this.ctx.log.warn("A resumed run failed", {
            "durable.run": run,
            "error.message": (err as Error).message,
          });
        }
      }
      await this.purgeFinished(workflow, journal);
    } catch (err) {
      // The sweep itself failed (an unreachable journal, a failed purge). Logged
      // rather than thrown: this runs on a timer with no caller to receive it,
      // and the next sweep may succeed.
      this.ctx.log.warn(
        "Could not sweep the journal for interrupted or finished runs",
        {},
        { error: this.ctx.errorValueOf(err) },
      );
    } finally {
      this.#sweeping = false;
    }
  }

  /**
   * Delete this workflow's runs that finished longer ago than its `retainFinished`.
   *
   * Only runs recorded under this workflow's name are listed, so each run is held
   * to its own workflow's window; a run with no recorded workflow or finish time
   * (written before they were) is never listed and stays.
   */
  private async purgeFinished(workflow: WorkflowController, journal: DurableJournal): Promise<void> {
    const { finishedRuns, deleteFinishedRun } = journal;
    if (!finishedRuns || !deleteFinishedRun) return;
    const cutoff = timestampMillis(this.ctx.now()) - workflow.retainFinishedMs;
    for (const run of await finishedRuns.call(journal, workflow.name, cutoff, PURGE_BATCH)) {
      if (await deleteFinishedRun.call(journal, run, cutoff)) {
        this.ctx.log.info("Purged a finished run", { "durable.run": run });
      }
    }
  }

  private workflow(): WorkflowController {
    return this.ctx.resolveRef(
      this.resource.workflow,
      (v): v is object => !!v && typeof (v as WorkflowController).execute === "function",
      () => `DurableLocal.Resumer "${this.resource.metadata.name}": 'workflow'`,
      "DurableLocal.Workflow",
    ) as unknown as WorkflowController;
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(
  resource: ResumerManifest,
  ctx: ResourceContext,
): Promise<ResumerController> {
  const controller = new ResumerController(resource, ctx);
  if (ctx.log.enabled(SEVERITY.debug)) {
    ctx.log.debug("Resumer created", { "durable.interval": `${controller.intervalMs}ms` });
  }
  return controller;
}
