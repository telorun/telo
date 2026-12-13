import { celTimestampFromMillis, isCancellationError, resolveInvocableDispatcher, type CancellationSource, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { isMaintainable, type SqlMetricsStore } from "./sql-metrics-store.js";

interface SweeperManifest {
  kind: string;
  metadata: { name: string };
  store?: unknown;
  pointsPurged?: unknown;
}

type Emit = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

export function register(): void {}

/**
 * The maintenance loop of one store, started when the Service runs: a pass at once,
 * then one every interval, a pass at a time. A failed pass is logged and the next
 * one tries again, since until a pass succeeds expired points only cost space.
 */
class Sweeper implements ResourceInstance {
  private disarm: (() => void) | undefined;
  private pass: Promise<void> | undefined;
  /** The in-flight pass's cancellation, cancelled when the loop stops. */
  private passSource: CancellationSource | undefined;
  private stopped = true;
  private releaseHold: (() => void) | undefined;

  constructor(
    private readonly describe: string,
    private readonly ctx: ResourceContext,
    private readonly store: SqlMetricsStore,
    private readonly pointsPurged: Emit,
  ) {}

  /** The hold keeps a maintenance-only application up; it is released after the loop has stopped and drained. */
  run() {
    return this.ctx
      .effect("kernel hold", async () => {
        this.releaseHold = this.ctx.acquireHold(`metrics maintenance ${this.describe}`);
        return { result: undefined, inverse: () => this.releaseHold?.() };
      })
      .effect("metrics maintenance", async () => {
        this.stopped = false;
        this.schedule(0);
        return {
          result: undefined,
          inverse: async () => {
            this.stopped = true;
            this.disarm?.();
            this.disarm = undefined;
            this.passSource?.cancel(`${this.describe} stopped`);
            await this.pass;
          },
        };
      });
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    // Pending work: the Service runs for this loop, so its next pass keeps the process up.
    this.disarm = this.ctx.clock.schedule(delayMs, () => {
      this.disarm = undefined;
      const source = this.ctx.createCancellationSource();
      this.passSource = source;
      this.pass = this.sweep(this.ctx.rootContext({ cancellation: source })).finally(() => {
        source.dispose();
        this.passSource = undefined;
        this.pass = undefined;
        this.schedule(this.store.maintenanceIntervalMs());
      });
    });
  }

  /** Each purge is announced inside the transaction removing it, so a handler's
   *  writes on the store's connection join it and a failing handler keeps the points. */
  private async sweep(root: InvokeContext): Promise<void> {
    try {
      await this.ctx.withZone(
        "pointsPurged",
        (zoneCtx, zone) =>
          this.store.maintain(zone, (report) =>
            this.pointsPurged(
              { tier: report.tier, points: report.points, before: celTimestampFromMillis(report.beforeMs) },
              zoneCtx,
            ).then(() => undefined),
          ),
        root,
      );
    } catch (error) {
      if (this.stopped && isCancellationError(error)) return;
      this.ctx.log.warn(`${this.describe}: a maintenance pass failed; the next pass tries again`, {}, { error });
    }
  }
}

/** MetricsSql.Sweeper — the controller behind `MetricsSql.Maintenance`. */
export async function create(resource: SweeperManifest, ctx: ResourceContext): Promise<Sweeper> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const store = ctx.resolveRef(resource.store, isMaintainable, () => `${describe}: 'store'`, "MetricsSql.Store");
  const pointsPurged = resolveInvocableDispatcher(resource.pointsPurged, ctx, () => `${describe}: 'pointsPurged'`);
  return new Sweeper(describe, ctx, store, pointsPurged);
}
