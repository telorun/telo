import { isCancellationError, type CancellationSource, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { evaluateRules, transition, type RuleOutcome } from "./evaluation.js";
import { alignedAt, isLive, liveHolds, syncedRow } from "./group-rows.js";
import type { DeclaredGroup } from "./rule-controllers.js";
import { isRuler, type Ruler } from "./ruler-controller.js";
import { issuesText, planOf, prepareGroup } from "./stored-groups.js";
import type { GroupPlan } from "./rule-view.js";
import type { SeriesState, StoredGroup } from "./store-contract.js";

interface EvaluatorManifest {
  kind: string;
  metadata: { name: string };
  ruler: unknown;
}

/** A saved group's version as this replica prepared it: its plan, or why it does not prepare. */
interface PreparedVersion {
  version: number;
  planned: { plan: GroupPlan } | { invalid: string };
  release(): Promise<void>;
}

/** A pass runs again at once while there is more to claim; otherwise at the next due instant, at least this often. */
const MAX_IDLE_MS = 5_000;
const MIN_WAIT_MS = 20;
/** Groups evaluated at once by one replica. */
const CONCURRENCY = 4;
/** How long a claim on a group holds; an evaluation outlasting it may be repeated by another replica, whose commit then loses. */
const LEASE_MS = 120_000;
/** How often the declared groups are synced and their holds renewed, apart from the evaluation passes. */
const SYNC_MS = 5_000;

/**
 * One `AlertRules.Evaluator`. While running, a sync loop keeps the store's rows for
 * the ruler's declared groups in line with the manifest and renews their holds,
 * and each pass leases the groups that are due and evaluates them: rules in
 * order, alerts posted, and the new state committed only while this replica's
 * lease still holds.
 */
export class Evaluator implements ResourceInstance {
  private readonly owner = crypto.randomUUID();
  /** Each saved group's prepared version, by group id; one handle per version, released when replaced. */
  private readonly prepared = new Map<string, PreparedVersion>();
  private disarm: (() => void) | undefined;
  private pass: Promise<void> | undefined;
  /** The in-flight pass's cancellation, cancelled when the loop stops. */
  private passSource: CancellationSource | undefined;
  /** A sync wrote rows while a pass was in flight, so the next pass runs at once. */
  private woken = false;
  private disarmSync: (() => void) | undefined;
  private syncing: Promise<void> | undefined;
  private syncSource: CancellationSource | undefined;
  private stopped = true;
  /** The declared groups another live declaration also holds, as the last sync read them. */
  private contested = new Set<string>();
  private releaseHold: (() => void) | undefined;

  constructor(
    readonly describe: string,
    private readonly name: string,
    private readonly ctx: ResourceContext,
    private readonly ruler: Ruler,
  ) {}

  /** The hold keeps an evaluator-only application up; it is released after the loop has stopped and drained. */
  run() {
    return this.ctx
      .effect("kernel hold", async () => {
        this.releaseHold = this.ctx.acquireHold(`rule evaluation ${this.name}`);
        return { result: undefined, inverse: () => this.releaseHold?.() };
      })
      .effect("rule evaluation", async () => {
        this.ruler.declaredGroups();
        this.stopped = false;
        this.scheduleSync(0);
        this.schedule(0);
        return { result: undefined, inverse: () => this.stop() };
      });
  }

  /**
   * Disarms both loops, cancels what is in flight and waits for it to settle,
   * releases every prepared version, then the leases this replica still holds, so
   * an evaluator started again over the store evaluates at once.
   */
  private async stop(): Promise<void> {
    this.stopped = true;
    this.disarm?.();
    this.disarmSync?.();
    this.disarm = undefined;
    this.disarmSync = undefined;
    this.passSource?.cancel(`${this.describe} stopped`);
    this.syncSource?.cancel(`${this.describe} stopped`);
    await this.pass;
    await this.syncing;
    for (const prepared of this.prepared.values()) await prepared.release();
    this.prepared.clear();
    try {
      await this.releaseLeases(this.ctx.rootContext());
    } catch (error) {
      this.ctx.log.warn(`${this.describe}: the leases it held could not be released on stop; they lapse within ${LEASE_MS / 1000}s`, {}, { error });
    }
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.disarm?.();
    // Both loops' next runs are pending work on the kernel's clock: they keep the process up.
    this.disarm = this.ctx.clock.schedule(delayMs, () => {
      this.disarm = undefined;
      const source = this.ctx.createCancellationSource();
      this.passSource = source;
      this.pass = this.runPass(this.ctx.rootContext({ cancellation: source }))
        .catch((error) => {
          if (!(this.stopped && isCancellationError(error))) {
            this.ctx.log.warn(`${this.describe}: an evaluation pass failed; the next pass tries again`, {}, { error });
          }
          return MAX_IDLE_MS;
        })
        .then((next) => {
          source.dispose();
          this.passSource = undefined;
          this.pass = undefined;
          const woken = this.woken;
          this.woken = false;
          this.schedule(woken ? 0 : next);
        });
    });
  }

  /** Runs the next pass at once: now when none is in flight, else as soon as the one in flight ends. */
  private wake(): void {
    if (this.pass) this.woken = true;
    else this.schedule(0);
  }

  private scheduleSync(delayMs: number): void {
    if (this.stopped) return;
    this.disarmSync = this.ctx.clock.schedule(delayMs, () => {
      this.disarmSync = undefined;
      const source = this.ctx.createCancellationSource();
      this.syncSource = source;
      this.syncing = this.syncDeclared(this.ctx.rootContext({ cancellation: source }))
        .catch((error) => {
          if (!(this.stopped && isCancellationError(error))) {
            this.ctx.log.warn(`${this.describe}: syncing the declared groups failed; the next sync tries again`, {}, { error });
          }
        })
        .then(() => {
          source.dispose();
          this.syncSource = undefined;
          this.syncing = undefined;
          this.scheduleSync(SYNC_MS);
        });
    });
  }

  /** One pass; answers how long to wait before the next. */
  private async runPass(root: InvokeContext): Promise<number> {
    const declared = this.ruler.declaredGroups();
    const declaredNames = [...declared.keys()];
    const rows = await this.ruler.store.transaction(undefined, (tx) => tx.groups({}), root);
    const saved = new Map(rows.flatMap((row) => (row.declaration === null && row.version !== null ? [[row.id, row.version] as const] : [])));
    await this.releasePrepared(saved);
    const leased = await this.ruler.store.transaction(
      undefined,
      (tx) => tx.leaseGroups({ owner: this.owner, now: this.ruler.now(), leaseMs: LEASE_MS, limit: CONCURRENCY, declaredNames }),
      root,
    );
    await Promise.all(leased.map((group) => this.evaluateLeased(group, declared, root)));
    if (leased.length === CONCURRENCY) return 0;
    const due = await this.ruler.store.transaction(undefined, (tx) => tx.nextDueAt({ declaredNames }), root);
    const next = due === undefined ? this.ruler.now() + MAX_IDLE_MS : due;
    return Math.min(MAX_IDLE_MS, Math.max(MIN_WAIT_MS, next - this.ruler.now()));
  }

  /**
   * Writes each declared group's row where the sync's conditions say so (see
   * `syncedRow`), and deletes every declared row that is no longer live, posting
   * its firing alerts resolved. A declared group whose name a saved group holds is
   * not evaluated, and is logged; so is a group that gains or loses another live
   * declaration.
   */
  private async syncDeclared(root: InvokeContext): Promise<void> {
    const declared = this.ruler.declaredGroups();
    const now = this.ruler.now();
    // Read unlocked; only the rows to write or delete are locked and judged again.
    const due = new Set<string>();
    const read = await this.ruler.store.transaction(undefined, (tx) => tx.groups({}), root);
    const readByName = new Map(read.map((row) => [row.name, row]));
    for (const row of read) if (!isLive(row, declared, now)) due.add(row.name);
    const contested = new Set<string>();
    for (const [name, group] of declared) {
      const row = readByName.get(name);
      if (row && row.declaration === null) {
        this.ctx.log.warn(`${this.describe}: the declared group "${name}" is not evaluated, since a saved group holds its name`);
        continue;
      }
      if (row && liveHolds(row, now).some((hold) => hold.digest !== group.plan.digest)) contested.add(name);
      if (syncedRow(group.plan, row, now)) due.add(name);
    }
    this.reportContested(contested);
    if (due.size === 0) return;
    const { removed, written } = await this.ruler.store.transaction(
      undefined,
      async (tx) => {
        const rows = new Map((await tx.groups({ names: [...due], lock: true })).map((row) => [row.name, row]));
        const put: StoredGroup[] = [];
        const insert: StoredGroup[] = [];
        for (const [name, group] of declared) {
          if (!due.has(name)) continue;
          const row = rows.get(name);
          if (row && row.declaration === null) continue;
          const next = syncedRow(group.plan, row, now);
          if (next) (row ? put : insert).push(next);
        }
        // A row read absent holds no lock, so another replica may have created it since: insert only if still absent.
        if (insert.length > 0) await tx.insertGroups(insert);
        if (put.length > 0) await tx.putGroups(put);
        const gone = [...rows.values()].filter((row) => !isLive(row, declared, now));
        const removed: { row: StoredGroup; series: SeriesState[] }[] = [];
        for (const row of gone) removed.push({ row, series: await tx.series({ group: row.id }) });
        if (gone.length > 0) await tx.deleteGroups(gone.map((row) => row.id));
        return { removed, written: put.length > 0 || insert.length > 0 };
      },
      root,
    );
    if (written) this.wake();
    for (const { row, series } of removed) await this.ruler.resolveAll(row, series, now, root);
  }

  /** Logs, in one line, the declared groups that gained or lost another live declaration since the last sync. */
  private reportContested(contested: Set<string>): void {
    const gained = [...contested].filter((name) => !this.contested.has(name));
    const lost = [...this.contested].filter((name) => !contested.has(name));
    this.contested = contested;
    if (gained.length === 0 && lost.length === 0) return;
    const quoted = (names: string[]) => names.map((name) => `"${name}"`).join(", ");
    const parts = [
      ...(gained.length > 0 ? [`${quoted(gained)} now also declared differently by another application (the store keeps the newest declaration; each evaluator evaluates by its own)`] : []),
      ...(lost.length > 0 ? [`${quoted(lost)} no longer declared differently elsewhere`] : []),
    ];
    this.ctx.log.info(`${this.describe}: declared groups ${parts.join("; ")}`);
  }

  /** Clears the lease of every row this replica still holds, so another evaluator need not wait for it to lapse. */
  private async releaseLeases(root: InvokeContext): Promise<void> {
    const held = (await this.ruler.store.transaction(undefined, (tx) => tx.groups({}), root)).filter((row) => row.lease?.owner === this.owner);
    if (held.length === 0) return;
    await this.ruler.store.transaction(
      undefined,
      async (tx) => {
        const rows = (await tx.groups({ ids: held.map((row) => row.id), lock: true })).filter((row) => row.lease?.owner === this.owner);
        if (rows.length > 0) await tx.putGroups(rows.map((row) => ({ ...row, lease: null })));
      },
      root,
    );
  }

  /** Releases each prepared version whose group is gone or at another version. */
  private async releasePrepared(saved: Map<string, number>): Promise<void> {
    for (const [id, prepared] of this.prepared) {
      if (saved.get(id) === prepared.version) continue;
      this.prepared.delete(id);
      await prepared.release();
    }
  }

  /**
   * The plan of a leased group, or why it cannot be evaluated; a saved group is
   * prepared once per version. A declared group is evaluated by this ruler's own
   * declaration of it, whichever declaration the row holds.
   */
  private async planOf(group: StoredGroup, declared: Map<string, DeclaredGroup>): Promise<{ plan: GroupPlan } | { invalid: string }> {
    if (group.declaration !== null) return { plan: declared.get(group.name)!.plan };
    if (group.definition === null || group.version === null) return { invalid: "the stored group holds no definition" };
    const cached = this.prepared.get(group.id);
    if (cached?.version === group.version) return cached.planned;
    if (cached) {
      this.prepared.delete(group.id);
      await cached.release();
    }
    const { issues, declaration } = await prepareGroup(this.ctx, group.definition, "/ruler", "/group");
    const entry: PreparedVersion = declaration
      ? { version: group.version, planned: { plan: planOf(group.definition, group.digest, declaration, this.ruler) }, release: () => declaration.release() }
      : { version: group.version, planned: { invalid: `the saved group no longer validates: ${issuesText(issues)}` }, release: async () => {} };
    this.prepared.set(group.id, entry);
    return entry.planned;
  }

  private async evaluateLeased(group: StoredGroup, declared: Map<string, DeclaredGroup>, root: InvokeContext): Promise<void> {
    const started = this.ruler.now();
    if (group.declaration !== null && !declared.has(group.name)) {
      // Unreachable through a store keeping its contract: a declared row is leased only under a name the ruler declares.
      this.ctx.log.error(
        `${this.describe}: the store answered a lease of the declared group "${group.name}", which this evaluator's ruler does not declare; ` +
          `the store contract leases a declared row only when its name is in 'declaredNames'. Nothing is committed; the lease lapses.`,
      );
      return;
    }
    try {
      const planned = await this.planOf(group, declared);
      const at = alignedAt(started, group.intervalMs);
      // A rule the row holds no record of yet is evaluated: the row may lag the declaration a replica evaluates by.
      const disabled = new Set(group.rules.filter((rule) => !rule.enabled).map((rule) => rule.name));
      let outcomes: RuleOutcome[];
      let plan: GroupPlan | undefined;
      if ("plan" in planned) {
        plan = planned.plan;
        const rules = plan.rules.filter((rule) => !disabled.has(rule.name));
        outcomes = await evaluateRules(plan, rules, { ctx: this.ctx, invokeCtx: root, at, queryAt: at - plan.queryOffsetMs, now: () => this.ruler.now() });
      } else {
        this.ctx.log.warn(`${this.describe}: group "${group.name}" is not evaluated: ${planned.invalid}`);
        outcomes = group.rules
          .filter((rule) => rule.enabled)
          .map((rule) => ({ name: rule.name, health: "error" as const, error: planned.invalid, durationMs: 0, active: "keepLast" as const }));
      }
      const prior = await this.ruler.store.transaction(undefined, (tx) => tx.series({ group: group.id }), root);
      const timing = new Map(plan?.rules.flatMap((rule) => (rule.alerting ? [[rule.name, rule.alerting]] : [])) ?? []);
      const next = transition(prior, outcomes, {
        group: group.id,
        version: group.version,
        // A replica evaluating a declared row by another declaration than the row's records it under its own.
        digest: plan?.digest ?? group.digest,
        at,
        intervalMs: group.intervalMs,
        resendDelayMs: this.ruler.resendDelayMs,
        timing,
      });
      const sent = await this.ruler.post(next.post, root);
      const put = new Map(next.put.map((series) => [`${series.rule}\n${series.fingerprint}`, series]));
      if (sent) {
        for (const { series } of next.post) {
          if (series) put.set(`${series.rule}\n${series.fingerprint}`, { ...series, lastSentAt: at });
        }
      }
      await this.commit(group, outcomes, [...put.values()], next.remove, at, started, root);
    } catch (error) {
      if (isCancellationError(error)) throw error;
      this.ctx.log.warn(`${this.describe}: group "${group.name}" could not be evaluated; its lease lapses and it is tried again`, {}, { error });
    }
  }

  /** Writes the evaluation unless another replica has leased the group since. */
  private async commit(
    group: StoredGroup,
    outcomes: RuleOutcome[],
    put: SeriesState[],
    remove: { group: string; rule: string; fingerprint: string }[],
    at: number,
    started: number,
    root: InvokeContext,
  ): Promise<void> {
    await this.ruler.store.transaction(
      undefined,
      async (tx) => {
        const [row] = await tx.groups({ ids: [group.id], lock: true });
        if (!row || row.lease?.owner !== this.owner || row.lease.token !== group.lease?.token) return;
        if (remove.length > 0) await tx.deleteSeries(remove);
        if (put.length > 0) await tx.putSeries(put);
        const byName = new Map(outcomes.map((outcome) => [outcome.name, outcome]));
        await tx.putGroups([
          {
            ...row,
            dueAt: at + row.intervalMs,
            lease: null,
            lastEvaluation: { at, durationMs: this.ruler.now() - started },
            rules: row.rules.map((rule) => {
              const outcome = byName.get(rule.name);
              return outcome
                ? { ...rule, health: outcome.health, lastError: outcome.error, lastEvaluatedAt: at, durationMs: outcome.durationMs }
                : rule;
            }),
          },
        ]);
      },
      root,
    );
  }
}

/** AlertRules.Evaluator. */
export async function create(resource: EvaluatorManifest, ctx: ResourceContext): Promise<Evaluator> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const ruler = ctx.resolveRef(resource.ruler, isRuler, () => `${describe}: 'ruler'`, "AlertRules.Ruler");
  return new Evaluator(describe, resource.metadata.name, ctx, ruler);
}
