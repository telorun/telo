import { integerInput, isCancellationError, timestampMillis, type CancellationSource, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import type { AlertingEvent, ManagerSession } from "./manager-contract.js";
import { emitters } from "./operation-controllers.js";
import type { ClaimedDelivery } from "./store-contract.js";
import { isStoredManager, type StoredManager } from "./stored-manager.js";

interface DispatchLoopManifest {
  kind: string;
  metadata: { name: string };
  manager: unknown;
  concurrency?: unknown;
  [slot: string]: unknown;
}

/** A pass runs again at once while there is more to claim; otherwise at the next due instant, at least this often. */
const MAX_IDLE_MS = 5_000;
const MIN_WAIT_MS = 20;
/** Purges run at most this often, and at least as often as the shortest retention. */
const PURGE_EVERY_MS = 60_000;

const SLOTS = ["alertResolved", "silenceExpired", "notificationSent", "notificationFailed", "alertsPurged"] as const satisfies readonly AlertingEvent["type"][];

/**
 * The dispatch loop of one `Alerting.Dispatcher`, started when the Service runs. Each
 * pass resolves alerts nobody re-posted, announces silences that ended, flushes the
 * groups that are due under a lease, delivers up to `concurrency` notifications at
 * once and purges what retention has passed, at least once a minute. A failed pass is logged
 * and the next one tries again.
 */
class DispatchLoop implements ResourceInstance {
  private readonly owner = crypto.randomUUID();
  private disarm: (() => void) | undefined;
  private pass: Promise<void> | undefined;
  /** Every unit of work in flight — the pass and each delivery — cancelled when the loop stops. */
  private readonly inFlight = new Set<CancellationSource>();
  private again = false;
  private stopped = true;
  private lastPurge = Number.NEGATIVE_INFINITY;
  private unsubscribe: (() => void) | undefined;
  private releaseHold: (() => void) | undefined;

  constructor(
    private readonly describe: string,
    private readonly ctx: ResourceContext,
    private readonly manager: StoredManager,
    private readonly concurrency: number,
    private readonly announce: (zoneCtx: InvokeContext) => (event: AlertingEvent) => Promise<void>,
  ) {}

  /** The hold keeps a dispatcher-only application up; it is released after the loop has stopped and drained. */
  run() {
    return this.ctx
      .effect("kernel hold", async () => {
        this.releaseHold = this.ctx.acquireHold(`alert dispatch ${this.describe}`);
        return { result: undefined, inverse: () => this.releaseHold?.() };
      })
      .effect("alert dispatch", async () => {
        this.stopped = false;
        this.unsubscribe = this.manager.onChange(() => this.wake());
        this.schedule(0);
        return { result: undefined, inverse: () => this.stop() };
      });
  }

  /** Disarms the timer, cancels the work in flight and waits for the pass to settle. */
  private async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribe?.();
    this.disarm?.();
    this.disarm = undefined;
    for (const source of this.inFlight) source.cancel(`${this.describe} stopped`);
    await this.pass;
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  private now(): number {
    return timestampMillis(this.ctx.now());
  }

  private purgeEveryMs(): number {
    const r = this.manager.store.settings();
    return Math.min(PURGE_EVERY_MS, r.resolvedAlertsMs, r.silencesMs, r.notificationsMs);
  }

  private wake(): void {
    if (this.stopped) return;
    if (this.pass) {
      this.again = true;
      return;
    }
    this.schedule(0);
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.disarm?.();
    // The next pass is pending work on the kernel's clock: it keeps the process up.
    this.disarm = this.ctx.clock.schedule(delayMs, () => {
      this.disarm = undefined;
      const source = this.ctx.createCancellationSource();
      this.inFlight.add(source);
      this.pass = this.runPass(this.ctx.rootContext({ cancellation: source }))
        .catch((error) => {
          if (!(this.stopped && isCancellationError(error))) this.ctx.log.warn(`${this.describe}: a dispatch pass failed; the next pass tries again`, {}, { error });
          return MAX_IDLE_MS;
        })
        .then((next) => {
          this.inFlight.delete(source);
          source.dispose();
          this.pass = undefined;
          const delay = this.again ? 0 : next;
          this.again = false;
          this.schedule(delay);
        });
    });
  }

  private zoned<T>(slot: (typeof SLOTS)[number], body: (session: ManagerSession) => Promise<T>, base: InvokeContext): Promise<T> {
    return this.ctx.withZone(slot, (zoneCtx, zone) => body({ now: this.now(), ctx: zoneCtx, zone, announce: this.announce(zoneCtx) }), base);
  }

  /** One pass; answers how long to wait before the next. */
  private async runPass(root: InvokeContext): Promise<number> {
    await this.zoned("alertResolved", (s) => this.manager.resolveEnded(s), root);
    await this.zoned("silenceExpired", (s) => this.manager.endSilences(s), root);
    const flushed = await this.manager.flushDueGroups(this.owner, this.concurrency, this.now(), root);
    const claimed = await this.manager.claimDeliveries(this.owner, this.concurrency, this.now(), root);
    await Promise.all(claimed.map((delivery) => this.deliver(delivery)));
    if (this.now() - this.lastPurge >= this.purgeEveryMs()) {
      await this.zoned("alertsPurged", (s) => this.manager.purge(s), root);
      this.lastPurge = this.now();
    }
    if (flushed === this.concurrency || claimed.length === this.concurrency) return 0;
    const purgeAt = this.lastPurge + this.purgeEveryMs();
    const due = await this.manager.nextDueAt(root);
    const next = due === undefined ? purgeAt : Math.min(due, purgeAt);
    return Math.min(MAX_IDLE_MS, Math.max(MIN_WAIT_MS, next - this.now()));
  }

  private async deliver(delivery: ClaimedDelivery): Promise<void> {
    const source = this.ctx.createCancellationSource();
    this.inFlight.add(source);
    const ctx = this.ctx.rootContext({ cancellation: source });
    try {
      const { entry, outcome } = await this.manager.attemptDelivery(delivery, ctx);
      await this.zoned(outcome.ok ? "notificationSent" : "notificationFailed", (s) => this.manager.settleDelivery(delivery, entry, outcome, s), ctx);
    } catch (error) {
      if (this.stopped && isCancellationError(error)) return;
      this.ctx.log.warn(`${this.describe}: notification ${delivery.id} could not be settled; its lease lapses and it is tried again`, {}, { error });
    } finally {
      this.inFlight.delete(source);
      source.dispose();
    }
  }
}

/** Alerting.DispatchLoop — the controller behind `Alerting.Dispatcher`. */
export async function create(resource: DispatchLoopManifest, ctx: ResourceContext): Promise<DispatchLoop> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const manager = ctx.resolveRef(resource.manager, isStoredManager, () => `${describe}: 'manager'`, "Alerting.StoredManager");
  const announce = emitters(resource, ctx, describe, SLOTS);
  return new DispatchLoop(describe, ctx, manager, integerInput(resource.concurrency) ?? 4, announce);
}
