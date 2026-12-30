import {
  durationNanos,
  isCancellationError,
  isSuspension,
  resolveInvocableDispatcher,
  toPlainJson,
  type CancellationSource,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { runPrefix } from "./crawl-identity.js";
import { isCrawler, type Crawler } from "./crawler-controller.js";
import { isPreviewer, type Previewer } from "./previewer-controller.js";
import { isSiteProposal, type SiteProposal } from "./site-proposal-controller.js";
import type { ProposalInput } from "./site-proposal.js";
import type { PreviewInput } from "./site-preview.js";
import { storedDefinition } from "./site-definition.js";
import { REQUEST_LEASE_MS, REQUEST_RENEW_MS, requestFailure } from "./site-requests.js";
import { inTransaction } from "./site-store-guard.js";
import type { JsonValue, RequestKind, StoredRequest, StoredSite } from "./site-store-contract.js";
import {
  beginRun,
  cancelEarlierDead,
  claimDeclared,
  CRAWL_ACTOR,
  DUE_LEASE_MS,
  finishRun,
  markSeeded,
  PROBE_INTERVAL_MS,
  span,
  sweep,
  unpreparedTooLong,
} from "./site-runs.js";

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

interface SchedulerManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
  visit: unknown;
  stats: unknown;
  list: unknown;
  cancel: unknown;
  previewer: unknown;
  proposal: unknown;
}

/** Requests of each kind one replica runs at once. */
const REQUEST_SLOTS = 2;
/** Finished requests past their retention deleted per pass. */
const PURGE_LIMIT = 100;

/** A finished preview or proposal is kept 30 days. */
const REQUEST_RETENTION_MS = 30 * 24 * 3_600_000;

/** A pass runs again at once while there is more to claim; otherwise at the next due instant, at most this far away. */
const MAX_IDLE_MS = 5_000;
const MIN_WAIT_MS = 20;
/** Sites started and seeded at once by one replica. */
const CLAIM_LIMIT = 4;
/** Runs probed per pass. */
const PROBE_LIMIT = 16;

/**
 * One worker's scheduling loop. Each pass renews this build's catalog and the
 * claims of the sites this application declares, claims due sites and starts and
 * seeds their runs, probes seeded runs for completion and records the complete
 * ones, claims preview and proposal requests to run beside it, then waits for
 * the earliest due instant the store reports.
 */
class Scheduler implements ResourceInstance {
  private readonly owner = crypto.randomUUID();
  private disarm: (() => void) | undefined;
  private pass: Promise<void> | undefined;
  private passSource: CancellationSource | undefined;
  private stopped = true;
  private visit!: Dispatch;
  private stats!: Dispatch;
  private list!: Dispatch;
  private cancel!: Dispatch;
  private previewer!: Previewer;
  private proposal!: SiteProposal;
  /** The requests this replica runs, each under a cancellation of its own. */
  private readonly running = new Map<string, { kind: RequestKind; source: CancellationSource; done: Promise<void> }>();

  constructor(
    private readonly describe: string,
    private readonly ctx: ResourceContext,
    private readonly crawler: Crawler,
    private readonly resource: SchedulerManifest,
  ) {}

  run() {
    const slot = (name: string) => () => `${this.describe}: '${name}'`;
    this.visit = resolveInvocableDispatcher(this.resource.visit, this.ctx, slot("visit"));
    this.stats = resolveInvocableDispatcher(this.resource.stats, this.ctx, slot("stats"));
    this.list = resolveInvocableDispatcher(this.resource.list, this.ctx, slot("list"));
    this.cancel = resolveInvocableDispatcher(this.resource.cancel, this.ctx, slot("cancel"));
    this.previewer = this.ctx.resolveRef(this.resource.previewer, isPreviewer, slot("previewer"), "Crawl.Previewer");
    this.proposal = this.ctx.resolveRef(this.resource.proposal, isSiteProposal, slot("proposal"), "Crawl.SiteProposal");
    return this.ctx
      .effect("kernel hold", async () => ({ result: undefined, inverse: this.ctx.acquireHold(`crawl worker ${this.crawler.registryName}`) }))
      .effect("crawl scheduling", async () => {
        this.stopped = false;
        this.schedule(0);
        return { result: undefined, inverse: () => this.stop() };
      });
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  private async stop(): Promise<void> {
    this.stopped = true;
    this.disarm?.();
    this.disarm = undefined;
    this.passSource?.cancel(`${this.describe} stopped`);
    await this.pass;
    // A request stopped here keeps its claim until it lapses, when another replica runs it again.
    for (const request of this.running.values()) request.source.cancel(`${this.describe} stopped`);
    await Promise.all([...this.running.values()].map((request) => request.done));
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.disarm = this.ctx.clock.schedule(delayMs, () => {
      this.disarm = undefined;
      const source = this.ctx.createCancellationSource();
      this.passSource = source;
      this.pass = this.runPass(this.ctx.rootContext({ cancellation: source }))
        .catch((error) => {
          if (!(this.stopped && isCancellationError(error))) {
            this.ctx.log.warn(`${this.describe}: a scheduling pass failed; the next pass tries again`, {}, { error });
          }
          return MAX_IDLE_MS;
        })
        .then((next) => {
          source.dispose();
          this.passSource = undefined;
          this.pass = undefined;
          this.schedule(next);
        });
    });
  }

  /** One pass; answers how long to wait before the next. */
  private async runPass(root: InvokeContext): Promise<number> {
    const registry = this.crawler;
    await registry.publishCatalog(root);
    await claimDeclared(registry, root);
    const declaredNames = registry.declaredNames();
    const claimed = await inTransaction(
      registry.sites,
      (tx) =>
        tx.claimDue({
          crawler: registry.registryName,
          owner: this.owner,
          lease: span(DUE_LEASE_MS),
          limit: CLAIM_LIMIT,
          declaredNames,
        }),
      root,
    );
    await Promise.all(claimed.map((row) => this.startClaimed(row, root)));
    await this.probe(root);
    await this.claimRequests(root);
    if (claimed.length === CLAIM_LIMIT) return 0;
    const due = await inTransaction(registry.sites, (tx) => tx.nextDue({ crawler: registry.registryName, declaredNames }), root);
    const waitMs = due === undefined ? MAX_IDLE_MS : Number(durationNanos(due) / 1_000_000n);
    return Math.min(MAX_IDLE_MS, Math.max(MIN_WAIT_MS, waitMs));
  }

  /** Starts a run on a site this replica claimed — or takes over an unseeded one — and seeds it. */
  private async startClaimed(claimed: StoredSite, root: InvokeContext): Promise<void> {
    const registry = this.crawler;
    const token = claimed.claim!.token;
    try {
      let row: StoredSite | undefined = claimed;
      if (!row.run) {
        row = await inTransaction(registry.sites, (tx) => beginRun(tx, registry, claimed, { claimToken: token }), root);
        if (!row) return;
      }
      const run = row.run!;
      await cancelEarlierDead(row.id, run.id, this.list, this.cancel, root);
      const seeded = (await this.visit({ op: "seed", site: row.id, run: run.id }, root)) as { outcome?: string };
      if (seeded.outcome === "parked") {
        // The seed stamped the run; one no replica prepares within the limit is abandoned.
        const stamped = await inTransaction(registry.sites, (tx) => tx.site({ crawler: registry.registryName, id: row!.id }), root);
        if (stamped?.run?.id === run.id && unpreparedTooLong(stamped)) {
          await finishRun(registry, stamped, "abandoned", "unprepared", registry.settings.runHistoryLimit, root);
          this.ctx.log.warn(`${this.describe}: run ${run.id} of site '${row.name}' was abandoned: no replica could prepare its configuration`);
          return;
        }
        this.ctx.log.info(`${this.describe}: site '${row.name}' cannot be prepared here; another replica seeds its run`);
        return;
      }
      await markSeeded(registry, row, token, root);
    } catch (error) {
      if (isCancellationError(error)) throw error;
      this.ctx.log.warn(`${this.describe}: a run of site '${claimed.name}' could not be started; it is retried once the claim lapses`, {}, { error });
    }
  }

  /**
   * Takes the probe turn of seeded runs: a run no replica could prepare for too
   * long is abandoned, one this replica can prepare has its stamp cleared, and one
   * with nothing pending, scheduled or running under its prefix is completed.
   */
  private async probe(root: InvokeContext): Promise<void> {
    const registry = this.crawler;
    const rows = await inTransaction(
      registry.sites,
      (tx) => tx.probeRuns({ crawler: registry.registryName, interval: span(PROBE_INTERVAL_MS), limit: PROBE_LIMIT }),
      root,
    );
    for (const row of rows) {
      const run = row.run!;
      try {
        if (run.unpreparedAt !== null) {
          const preparable =
            run.revision === null ? registry.declaredSite(row.name) !== undefined : (await registry.savedSite(row.id, run.revision)) !== undefined;
          if (preparable) {
            await inTransaction(
              registry.sites,
              (tx) =>
                tx.updateSite({
                  crawler: registry.registryName,
                  id: row.id,
                  expect: { runId: run.id, runUnprepared: true },
                  set: { runUnprepared: false },
                  actor: CRAWL_ACTOR,
                }),
              root,
            );
          } else if (unpreparedTooLong(row)) {
            await finishRun(registry, row, "abandoned", "unprepared", registry.settings.runHistoryLimit, root);
            continue;
          }
        }
        const stats = (await this.stats({ idPrefix: runPrefix(row.id, run.id), limit: 1 }, root)) as {
          pending: number | bigint;
          scheduled: number | bigint;
          running: number | bigint;
        };
        if (Number(stats.pending) + Number(stats.scheduled) + Number(stats.running) === 0) {
          await finishRun(registry, row, "completed", null, registry.settings.runHistoryLimit, root);
        }
      } catch (error) {
        if (isCancellationError(error)) throw error;
        this.ctx.log.warn(`${this.describe}: run ${run.id} of site '${row.name}' could not be probed; the next turn tries again`, {}, { error });
      }
    }
    await sweep(registry, root);
  }
  /** Purges finished requests past their retention, then claims requests of each kind while this replica has room for them. */
  private async claimRequests(root: InvokeContext): Promise<void> {
    const registry = this.crawler;
    for (const kind of ["preview", "proposal"] as const) {
      await inTransaction(registry.sites, (tx) => tx.purgeRequests({ crawler: registry.registryName, kind, limit: PURGE_LIMIT }), root);
      while (!this.stopped && [...this.running.values()].filter((request) => request.kind === kind).length < REQUEST_SLOTS) {
        const claimed = await inTransaction(
          registry.sites,
          (tx) => tx.claimRequest({ crawler: registry.registryName, kind, owner: this.owner, lease: span(REQUEST_LEASE_MS) }),
          root,
        );
        if (!claimed) break;
        this.startRequest(claimed);
      }
    }
  }

  /** Runs a claimed request beside the scheduling passes, under a cancellation of its own. */
  private startRequest(request: StoredRequest): void {
    const key = `${request.kind}/${request.id}`;
    const source = this.ctx.createCancellationSource();
    const done = this.runRequest(request, source)
      .catch((error) => {
        if (!isCancellationError(error)) {
          this.ctx.log.warn(`${this.describe}: ${request.kind} ${request.id} could not be recorded; it runs again once its claim lapses`, {}, { error });
        }
      })
      .finally(() => {
        source.dispose();
        this.running.delete(key);
      });
    this.running.set(key, { kind: request.kind, source, done });
  }

  /**
   * Runs one request and settles it under its fencing token: a preview records
   * its result, a proposal saves its draft and settles in one transaction, so a
   * replica that lost the claim writes neither. A cancelled request is left to
   * lapse and run again.
   */
  private async runRequest(request: StoredRequest, source: CancellationSource): Promise<void> {
    const registry = this.crawler;
    const token = request.claim!.token;
    const context = this.ctx.rootContext({ cancellation: source });
    const finish = (state: "completed" | "failed", result: JsonValue | null, failure: JsonValue | null) =>
      inTransaction(
        registry.sites,
        (tx) =>
          tx.finishRequest({ crawler: registry.registryName, kind: request.kind, id: request.id, token, state, result, failure, retention: span(REQUEST_RETENTION_MS) }),
        context,
      );
    const stopRenewing = this.renewRequest(request, token, source);
    let settled: boolean;
    try {
      if (request.kind === "preview") {
        const result = await this.previewer.preview(storedInput<PreviewInput>(request), context);
        settled = await finish("completed", toPlainJson(result) as JsonValue, null);
      } else {
        const outcome = await this.proposal.propose(storedInput<ProposalInput>(request), context, (tx, saved) =>
          tx.finishRequest({
            crawler: registry.registryName,
            kind: "proposal",
            id: request.id,
            token,
            state: "completed",
            result: toPlainJson(saved) as JsonValue,
            failure: null,
            retention: span(REQUEST_RETENTION_MS),
          }),
        );
        settled = outcome !== undefined;
      }
    } catch (error) {
      if (isCancellationError(error) || isSuspension(error)) throw error;
      this.ctx.log.warn(`${this.describe}: ${request.kind} ${request.id} failed`, {}, { error });
      settled = await finish("failed", null, requestFailure(error));
    } finally {
      stopRenewing();
    }
    if (!settled) this.ctx.log.info(`${this.describe}: ${request.kind} ${request.id} was claimed again elsewhere; its outcome here is dropped`);
  }

  /** Renews a running request's claim; one no longer held cancels the request. */
  private renewRequest(request: StoredRequest, token: number, source: CancellationSource): () => void {
    let disarm: (() => void) | undefined;
    let stopped = false;
    const arm = () => {
      disarm = this.ctx.clock.schedule(
        REQUEST_RENEW_MS,
        () => {
          inTransaction(this.crawler.sites, (tx) =>
            tx.renewRequest({ crawler: this.crawler.registryName, kind: request.kind, id: request.id, token, lease: span(REQUEST_LEASE_MS) }),
          )
            .then((held) => {
              if (!held) source.cancel(`${request.kind} ${request.id} was claimed again elsewhere`);
            })
            .catch((error) => {
              this.ctx.log.warn(`${this.describe}: the claim of ${request.kind} ${request.id} could not be renewed; the next renewal tries again`, {}, { error });
            })
            .finally(() => {
              if (!stopped) arm();
            });
        },
        { background: true },
      );
    };
    arm();
    return () => {
      stopped = true;
      disarm?.();
    };
  }
}

/** What a request was asked, its site read as a stored definition. */
function storedInput<T extends PreviewInput | ProposalInput>(request: StoredRequest): T {
  const input = request.input as unknown as T;
  return { ...input, site: storedDefinition(input.site) };
}

/** Crawl.Scheduler. */
export async function create(resource: SchedulerManifest, ctx: ResourceContext): Promise<Scheduler> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const crawler = ctx.resolveRef(resource.crawler, isCrawler, () => `${describe}: 'crawler'`, "Crawl.Crawler");
  return new Scheduler(describe, ctx, crawler, resource);
}
