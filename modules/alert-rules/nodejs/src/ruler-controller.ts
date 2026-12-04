import { InvokeError, isCancellationError, RuntimeError, timestampMillis, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { transition, type Posting } from "./evaluation.js";
import { effectiveGroup, effectiveGroups, isLive } from "./group-rows.js";
import { durationMs } from "./instants.js";
import { isDeclaredGroup, type DeclaredGroup } from "./rule-controllers.js";
import type { StoredRuleCalls } from "./stored-groups.js";
import { isAlertRulesStore, type AlertRulesStore, type SeriesState, type StoredGroup } from "./store-contract.js";

interface RulerManifest {
  kind: string;
  metadata: { name: string };
  store: unknown;
  alertmanagers?: unknown[];
  sources?: Record<string, unknown>;
  recordTargets?: Record<string, unknown>;
  resendDelay?: unknown;
}

/**
 * One `AlertRules.Ruler`: what evaluation, the group operations and previews
 * reach through it — the store, the groups declared on it, the calls a saved
 * rule's keys name, posting alerts, and the clock. It performs no I/O of its own
 * until called.
 */
export class Ruler implements ResourceInstance, StoredRuleCalls {
  constructor(
    readonly describe: string,
    private readonly resource: RulerManifest,
    private readonly ctx: ResourceContext,
    readonly store: AlertRulesStore,
    readonly resendDelayMs: number,
  ) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  now(): number {
    return timestampMillis(this.ctx.now());
  }

  /** The declared groups on this ruler's store, by name. */
  declaredGroups(): Map<string, DeclaredGroup> {
    const groups = new Map<string, DeclaredGroup>();
    for (const { target, instance } of this.ctx.resolveCoReferrers("/store")) {
      if (!isDeclaredGroup(instance)) continue;
      if (groups.has(instance.plan.name)) {
        throw new RuntimeError(
          "ERR_ALERT_RULES_GROUP_NAME_DUPLICATE",
          `${this.describe}: ${target.ref.kind} "${target.ref.name}" claims the group name "${instance.plan.name}" another group on the same store claims; their rules and state would collide — give each group a name of its own.`,
        );
      }
      groups.set(instance.plan.name, instance);
    }
    return groups;
  }

  /** Whether a stored row stands for its group on this ruler; a row that is not live reads as absent. */
  isLive(row: StoredGroup): boolean {
    return isLive(row, this.declaredGroups(), this.now());
  }

  /**
   * The group a name means on this ruler, given the row the store holds under it:
   * a saved row; for a group this ruler declares, its own declaration with each
   * rule's record taken by name from the stored row, whether or not one is stored;
   * else a live declared row as stored; else none.
   */
  effectiveGroup(name: string, row: StoredGroup | undefined): StoredGroup | undefined {
    return effectiveGroup(name, row, this.declaredGroups(), this.now());
  }

  /** Every group on this ruler, read from the rows the store holds, by name. */
  effectiveGroups(rows: readonly StoredGroup[]): StoredGroup[] {
    return effectiveGroups(rows, this.declaredGroups(), this.now());
  }

  async query(source: string, inputs: Record<string, unknown>, time: unknown, invokeCtx: InvokeContext): Promise<unknown> {
    const target = this.ctx.ensureKindRef(this.slotTarget("sources", source));
    return this.ctx.invoke(target.kind, target.name, inputs, { holderInputs: { time }, ctx: invokeCtx });
  }

  async record(key: string, time: unknown, samples: unknown, invokeCtx: InvokeContext): Promise<void> {
    const target = this.ctx.ensureKindRef(this.slotTarget("recordTargets", key));
    await this.ctx.invoke(target.kind, target.name, {}, { holderInputs: { time, samples }, ctx: invokeCtx });
  }

  private slotTarget(slot: "sources" | "recordTargets", key: string): unknown {
    const target = this.resource[slot]?.[key];
    if (target === undefined) {
      throw new InvokeError(slot === "sources" ? "SOURCE_NOT_FOUND" : "RECORD_TARGET_NOT_FOUND", `${this.describe}: '${slot}' holds no key "${key}"`, { key });
    }
    return target;
  }

  /** Posts every firing alert of a group's series resolved at `at`; for a group whose state is being deleted. */
  async resolveAll(row: StoredGroup, series: SeriesState[], at: number, root: InvokeContext): Promise<void> {
    const posting = transition(series, [], {
      group: row.id,
      version: row.version,
      digest: row.digest,
      at,
      intervalMs: row.intervalMs,
      resendDelayMs: this.resendDelayMs,
      timing: new Map(),
    });
    await this.post(posting.post, root);
  }

  /** Posts alerts to every alert manager; true when every manager took them. */
  async post(postings: Posting[], root: InvokeContext): Promise<boolean> {
    if (postings.length === 0) return true;
    const alerts = postings.map((posting) => posting.alert);
    let all = true;
    for (const [index, manager] of (this.resource.alertmanagers ?? []).entries()) {
      try {
        const target = this.ctx.ensureKindRef(manager);
        await this.ctx.invoke(target.kind, target.name, {}, { holderInputs: { alerts }, ctx: root });
      } catch (error) {
        if (isCancellationError(error)) throw error;
        all = false;
        this.ctx.log.warn(`${this.describe}: alert manager ${index} did not take ${alerts.length} alerts; they are posted again next evaluation`, {}, { error });
      }
    }
    return all;
  }
}

export function isRuler(value: unknown): value is Ruler {
  return value instanceof Ruler;
}

/** AlertRules.Ruler. */
export async function create(resource: RulerManifest, ctx: ResourceContext): Promise<Ruler> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const store = ctx.resolveRef(resource.store, isAlertRulesStore, () => `${describe}: 'store'`, "AlertRules.Store");
  return new Ruler(describe, resource, ctx, store, durationMs(resource.resendDelay ?? 60_000, `${describe}: 'resendDelay'`));
}
