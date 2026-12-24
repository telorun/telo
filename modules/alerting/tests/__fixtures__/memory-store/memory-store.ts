import { storeSettingsOf } from "@telorun/alerting";
import { InvokeError, timestampMillis } from "@telorun/sdk";

interface State {
  alerts: Map<string, any>;
  groups: Map<string, any>;
  silences: Map<string, any>;
  notifications: Map<string, any>;
  deliveries: Map<string, any>;
}

const emptyState = (): State => ({ alerts: new Map(), groups: new Map(), silences: new Map(), notifications: new Map(), deliveries: new Map() });

const clone = <T>(value: T): T => structuredClone(value);

function pick<T>(map: Map<string, T>, ids?: readonly string[]): T[] {
  return ids ? ids.flatMap((id) => (map.has(id) ? [map.get(id)!] : [])) : [...map.values()];
}

/** One transaction's view: every read answers copies, every write replaces by id. */
function transactionOver(state: State, claims: { next: number }) {
  return {
    async alerts(q: any) {
      return pick(state.alerts, q.ids)
        .filter((a) => q.firing === undefined || (a.resolvedAt === null) === q.firing)
        .filter((a) => q.group === undefined || a.groups.includes(q.group))
        .filter((a) => q.endedBy === undefined || a.endsAt <= q.endedBy)
        .map(clone);
    },
    async putAlerts(alerts: any[]) {
      for (const a of alerts) state.alerts.set(a.id, clone(a));
    },
    async deleteAlerts(ids: string[]) {
      for (const id of ids) state.alerts.delete(id);
    },
    async groups(q: any) {
      return pick(state.groups, q.ids).map(clone);
    },
    async putGroups(groups: any[]) {
      for (const g of groups) state.groups.set(g.id, clone(g));
    },
    async deleteGroups(ids: string[]) {
      for (const id of ids) state.groups.delete(id);
    },
    async leaseGroups(r: any) {
      const due = [...state.groups.values()]
        .filter((g) => g.dueAt <= r.now && (g.lease === null || g.lease.expiresAt <= r.now))
        .sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id))
        .slice(0, r.limit);
      for (const g of due) g.lease = { owner: r.owner, token: (g.lease?.token ?? 0) + 1, expiresAt: r.now + r.leaseMs };
      return due.map(clone);
    },
    async silences(q: any) {
      return pick(state.silences, q.ids)
        .filter((s) => q.endedUnannouncedBy === undefined || (!s.endAnnounced && s.endsAt <= q.endedUnannouncedBy))
        .map(clone);
    },
    async putSilences(silences: any[]) {
      for (const s of silences) state.silences.set(s.id, clone(s));
    },
    async notifications(q: any) {
      return pick(state.notifications, q.ids)
        .filter((n) => q.group === undefined || n.group === q.group)
        .filter((n) => q.receiver === undefined || n.receiver === q.receiver)
        .filter((n) => !q.before || n.createdAt < q.before.createdAt || (n.createdAt === q.before.createdAt && n.id < q.before.id))
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        .slice(0, q.limit)
        .map(clone);
    },
    async putNotifications(entries: any[]) {
      for (const n of entries) state.notifications.set(n.id, clone(n));
    },
    async enqueueDeliveries(items: any[]) {
      return items.map((item) => {
        if (state.deliveries.has(item.id)) return "duplicate" as const;
        state.deliveries.set(item.id, { ...item, attempts: 0, claim: null, leaseUntil: 0 });
        return "stored" as const;
      });
    },
    async claimDeliveries(r: any) {
      const heads = new Map<string, any>();
      for (const d of state.deliveries.values()) {
        const head = heads.get(d.orderingKey);
        if (!head || d.enqueuedAt < head.enqueuedAt || (d.enqueuedAt === head.enqueuedAt && d.id < head.id)) heads.set(d.orderingKey, d);
      }
      const claimable = [...heads.values()]
        .filter((d) => (d.claim === null ? d.visibleAt <= r.now : d.leaseUntil <= r.now))
        .sort((a, b) => a.enqueuedAt - b.enqueuedAt || a.id.localeCompare(b.id))
        .slice(0, r.limit);
      return claimable.map((d) => {
        d.attempts++;
        d.claim = `${r.owner}:${claims.next++}`;
        d.leaseUntil = r.now + r.leaseMs;
        return { id: d.id, orderingKey: d.orderingKey, claim: d.claim, attempt: d.attempts };
      });
    },
    async completeDelivery(claim: string) {
      const d = [...state.deliveries.values()].find((x) => x.claim === claim);
      if (!d) return "lost" as const;
      state.deliveries.delete(d.id);
      return "settled" as const;
    },
    async releaseDelivery(claim: string, visibleAt: number) {
      const d = [...state.deliveries.values()].find((x) => x.claim === claim);
      if (!d) return "lost" as const;
      d.claim = null;
      d.visibleAt = visibleAt;
      return "settled" as const;
    },
    async killDelivery(claim: string) {
      return this.completeDelivery(claim);
    },
    async nextDueAt() {
      const instants = [
        ...[...state.groups.values()].map((g) => (g.lease ? Math.max(g.dueAt, g.lease.expiresAt) : g.dueAt)),
        ...[...state.deliveries.values()].map((d) => (d.claim === null ? d.visibleAt : d.leaseUntil)),
        ...[...state.alerts.values()].filter((a) => a.resolvedAt === null).map((a) => a.endsAt),
        ...[...state.silences.values()].filter((s) => !s.endAnnounced).map((s) => s.endsAt),
      ];
      return instants.length > 0 ? Math.min(...instants) : undefined;
    },
    async purge(c: any) {
      const counts = { alerts: 0, silences: 0, notifications: 0 };
      for (const a of [...state.alerts.values()]) {
        if (a.resolvedAt !== null && a.groups.length === 0 && a.resolvedAt < c.resolvedAlerts) state.alerts.delete(a.id), counts.alerts++;
      }
      for (const s of [...state.silences.values()]) if (s.endsAt < c.silences) state.silences.delete(s.id), counts.silences++;
      for (const n of [...state.notifications.values()]) if (n.createdAt < c.notifications) state.notifications.delete(n.id), counts.notifications++;
      return counts;
    },
  };
}

/**
 * Serializes every transaction behind one lock and restores the state it started
 * from when the body throws. A call made inside a zone this store bound joins that
 * transaction, so a handler announced from a change sees and rolls back with it.
 */
class MemoryStore {
  private state = emptyState();
  private lock: Promise<void> = Promise.resolve();
  private readonly bound = new Map<unknown, any>();
  private readonly claims = { next: 1 };

  constructor(
    private readonly resource: any,
    private readonly ctx: any,
  ) {}

  settings() {
    return storeSettingsOf(this.resource);
  }

  async transaction<T>(zone: unknown, body: (tx: any) => Promise<T>, invokeCtx?: any): Promise<T> {
    if (invokeCtx) {
      for (const entry of this.ctx.zonesFor(this, invokeCtx)) {
        const joined = this.bound.get(entry);
        if (joined) return body(joined);
      }
    }
    const previous = this.lock;
    let release!: () => void;
    this.lock = new Promise((resolve) => (release = resolve));
    await previous;
    const snapshot = clone(this.state);
    const tx = transactionOver(this.state, this.claims);
    if (zone) this.bound.set(zone, tx);
    try {
      return await body(tx);
    } catch (error) {
      this.state = snapshot;
      throw error;
    } finally {
      if (zone) this.bound.delete(zone);
      release();
    }
  }

  snapshot() {
    return {};
  }
}

export const Store = {
  async create(resource: any, ctx: any) {
    return new MemoryStore(resource, ctx);
  },
};

class InboxInstance {
  calls = 0;
  readonly accepted: unknown[] = [];
  private readonly keys = new Set<unknown>();

  constructor(
    private readonly failFirst: number,
    private readonly failAfterTaking: number,
    private readonly dedupeBy: string | undefined,
  ) {}

  async invoke(inputs: Record<string, unknown>) {
    this.calls++;
    if (this.calls <= this.failFirst) throw new InvokeError("INBOX_UNAVAILABLE", `call ${this.calls} of the first ${this.failFirst} fails`);
    const key = this.dedupeBy === undefined ? undefined : inputs[this.dedupeBy];
    if (key === undefined || !this.keys.has(key)) {
      this.keys.add(key);
      this.accepted.push(structuredClone(inputs));
    }
    if (this.calls <= this.failAfterTaking) throw new InvokeError("INBOX_UNAVAILABLE", `call ${this.calls} of the first ${this.failAfterTaking} takes effect, then fails`);
    return {};
  }

  snapshot() {
    return {};
  }
}

export const Inbox = {
  async create(resource: any) {
    return new InboxInstance(Number(resource.failFirst ?? 0), Number(resource.failAfterTaking ?? 0), resource.dedupeBy);
  },
};

const isManager = (v: unknown): v is any => typeof (v as any)?.claimDeliveries === "function" && typeof (v as any)?.settleDelivery === "function";

/** One dispatcher pass of delivery at a stated instant, so a test steps past a claim's lapse instead of waiting for it. */
export const Dispatch = {
  async create(resource: any, ctx: any) {
    return {
      invoke: async (inputs: { at: unknown; flush?: boolean; crash?: boolean }, invokeCtx?: any) => {
        const manager = ctx.resolveRef(resource.manager, isManager, () => "Dispatch: 'manager'");
        const now = timestampMillis(inputs.at as never);
        if (inputs.flush) await manager.flushDueGroups("fixture", 10, now, invokeCtx);
        const claimed = await manager.claimDeliveries("fixture", 10, now, invokeCtx);
        for (const delivery of claimed) {
          const { entry, outcome } = await manager.attemptDelivery(delivery, invokeCtx);
          if (!inputs.crash) await manager.settleDelivery(delivery, entry, outcome, { now, ctx: invokeCtx });
        }
        return { claimed: claimed.length };
      },
      snapshot: () => ({}),
    };
  },
};

export const Received = {
  async create(resource: any, ctx: any) {
    return {
      invoke: async () => {
        const inbox = ctx.resolveRef(resource.inbox, (v: unknown): v is InboxInstance => v instanceof InboxInstance, () => "Received: 'inbox'");
        return { calls: inbox.calls, accepted: structuredClone(inbox.accepted) };
      },
      snapshot: () => ({}),
    };
  },
};
