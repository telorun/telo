import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { durationNanos, InvokeError, isCelDuration, isCelTimestamp, timestampMillis } from "@telorun/sdk";

interface State {
  groups: Map<string, any>;
  versions: Map<string, any>;
  series: Map<string, any>;
}

/** What one write changing a declared group's declaration or digest left on its row. */
interface DeclarationWrite {
  at: number;
  digest: string;
  /** Whether the write changed the row's digest; a first write does. */
  digestChanged: boolean;
  /** The digests of the row's holds after the write, by generation. */
  holds: string[];
}

/** What happened to a group's row across a run, kept per database by group name. */
interface GroupHistory {
  declarationWrites: DeclarationWrite[];
  /** Writes leaving any rule with health `error`. */
  errorWrites: number;
}

const emptyState = (): State => ({ groups: new Map(), versions: new Map(), series: new Map() });
const clone = <T>(value: T): T => structuredClone(value);
const seriesKey = (k: any) => `${k.group}\n${k.rule}\n${k.fingerprint}`;

/**
 * One transaction's view: every read answers copies, every write replaces by key.
 * `shortenHold` caps each hold of a declared group as it is written, so a test sees
 * a hold lapse without waiting for the evaluator's own; `observe` sees each group
 * written and every lease taken.
 */
function transactionOver(state: State, shortenHold: (group: any) => any, observe: Observer) {
  return {
    async groups(q: any) {
      return [...state.groups.values()]
        .filter((g) => !q.ids || q.ids.includes(g.id))
        .filter((g) => !q.names || q.names.includes(g.name))
        .map(clone);
    },
    async putGroups(groups: any[]) {
      for (const g of groups) {
        const written = shortenHold(clone(g));
        observe.written(state.groups.get(g.id), written);
        state.groups.set(g.id, written);
      }
    },
    async insertGroups(groups: any[]) {
      for (const g of groups) {
        if (state.groups.has(g.id)) continue;
        const written = shortenHold(clone(g));
        observe.written(undefined, written);
        state.groups.set(g.id, written);
      }
    },
    async deleteGroups(ids: string[]) {
      for (const id of ids) {
        state.groups.delete(id);
        for (const [key, v] of state.versions) if (v.group === id) state.versions.delete(key);
        for (const [key, s] of state.series) if (s.group === id) state.series.delete(key);
      }
    },
    async leaseGroups(r: any) {
      const due = [...state.groups.values()]
        .filter((g) => eligible(g, r.declaredNames))
        .filter((g) => g.dueAt <= r.now && (g.lease === null || g.lease.expiresAt <= r.now))
        .sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id))
        .slice(0, r.limit);
      for (const g of due) {
        g.lease = { owner: r.owner, token: (g.lease?.token ?? 0) + 1, expiresAt: r.now + r.leaseMs };
        observe.leased(g.name);
      }
      return due.map(clone);
    },
    async nextDueAt(r: any) {
      const instants = [...state.groups.values()]
        .filter((g) => eligible(g, r.declaredNames))
        .map((g) => (g.lease ? Math.max(g.dueAt, g.lease.expiresAt) : g.dueAt));
      return instants.length > 0 ? Math.min(...instants) : undefined;
    },
    async groupVersions(q: any) {
      return [...state.versions.values()]
        .filter((v) => v.group === q.group && (!q.versions || q.versions.includes(v.version)))
        .sort((a, b) => a.version - b.version)
        .map(clone);
    },
    async putGroupVersions(versions: any[]) {
      for (const v of versions) state.versions.set(`${v.group}\n${v.version}`, clone(v));
    },
    async series(q: any) {
      return [...state.series.values()].filter((s) => s.group === q.group && (!q.rules || q.rules.includes(s.rule))).map(clone);
    },
    async putSeries(series: any[]) {
      for (const s of series) state.series.set(seriesKey(s), clone(s));
    },
    async deleteSeries(keys: any[]) {
      for (const k of keys) state.series.delete(seriesKey(k));
    },
  };
}

/** Every saved row may be leased, and a declared row only under a name the caller declares. */
const eligible = (g: any, declaredNames: string[]) => g.declaration === null || declaredNames.includes(g.name);

interface Observer {
  written(before: any, after: any): void;
  leased(name: string): void;
}

/** The state and the lock every store over one database serializes on, and what was written to it. */
interface Database {
  state: State;
  lock: Promise<void>;
  history: Map<string, GroupHistory>;
}

/** Databases stores share by name, per kernel, as two applications share one store's tables. */
const shared = new Map<string, Database>();

interface StoreOptions {
  file?: string;
  reset?: boolean;
  shared?: string;
  holdMs?: number;
}

/**
 * Serializes every transaction behind one lock and restores the state it started
 * from when the body throws. A call made inside a zone this store bound joins that
 * transaction, so a handler announced from a change sees and rolls back with it.
 */
class MemoryStore {
  private readonly db: Database;
  /** Leases taken through this store, by group name. */
  private readonly leases = new Map<string, number>();
  private readonly bound = new Map<unknown, any>();
  private readonly file?: string;

  /**
   * With `file`, the state is read from it at creation (unless `reset`) and written
   * to it after every transaction, so a later boot reads it. With `shared`, every
   * store of the name in the kernel works on one state. With `holdMs`, a declared
   * group's hold is cut to that long after it is written.
   */
  constructor(
    private readonly ctx: any,
    private readonly options: StoreOptions = {},
  ) {
    this.file = options.file;
    const key = options.shared === undefined ? undefined : `${ctx.kernelInstanceId}\n${options.shared}`;
    const existing = key === undefined ? undefined : shared.get(key);
    this.db = existing ?? { state: emptyState(), lock: Promise.resolve(), history: new Map() };
    if (key !== undefined && !existing) shared.set(key, this.db);
    if (this.file && !options.reset && existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, "utf8"));
      this.db.state = { groups: new Map(saved.groups), versions: new Map(saved.versions), series: new Map(saved.series) };
    }
    this.persist();
  }

  private get state(): State {
    return this.db.state;
  }

  private shortenHold = (group: any) => {
    if (this.options.holdMs === undefined || !group.declaration) return group;
    const cap = timestampMillis(this.ctx.now()) + this.options.holdMs;
    return { ...group, declaration: { holds: group.declaration.holds.map((hold: any) => ({ ...hold, expiresAt: Math.min(hold.expiresAt, cap) })) } };
  };

  private historyOf(name: string): GroupHistory {
    let history = this.db.history.get(name);
    if (!history) this.db.history.set(name, (history = { declarationWrites: [], errorWrites: 0 }));
    return history;
  }

  private observer: Observer = {
    written: (before, after) => {
      const history = this.historyOf(after.name);
      if (after.rules.some((rule: any) => rule.health === "error")) history.errorWrites++;
      if (!after.declaration) return;
      const declarationChanged = JSON.stringify(before?.declaration ?? null) !== JSON.stringify(after.declaration);
      const digestChanged = before?.digest !== after.digest;
      if (!declarationChanged && !digestChanged) return;
      history.declarationWrites.push({
        at: timestampMillis(this.ctx.now()),
        digest: after.digest,
        digestChanged,
        holds: [...after.declaration.holds].sort((a: any, b: any) => a.generation - b.generation).map((hold: any) => hold.digest),
      });
    },
    leased: (name) => this.leases.set(name, (this.leases.get(name) ?? 0) + 1),
  };

  private persist(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const { groups, versions, series } = this.state;
    writeFileSync(this.file, JSON.stringify({ groups: [...groups], versions: [...versions], series: [...series] }));
  }

  async transaction<T>(zone: unknown, body: (tx: any) => Promise<T>, invokeCtx?: any): Promise<T> {
    if (invokeCtx) {
      for (const entry of this.ctx.zonesFor(this, invokeCtx)) {
        const joined = this.bound.get(entry);
        if (joined) return body(joined);
      }
    }
    const previous = this.db.lock;
    let release!: () => void;
    this.db.lock = new Promise((resolve) => (release = resolve));
    await previous;
    const snapshot = clone(this.state);
    const tx = transactionOver(this.state, this.shortenHold, this.observer);
    if (zone) this.bound.set(zone, tx);
    try {
      const result = await body(tx);
      this.persist();
      return result;
    } catch (error) {
      this.db.state = snapshot;
      throw error;
    } finally {
      if (zone) this.bound.delete(zone);
      release();
    }
  }

  /**
   * What happened to a group on this store's database — its stored digest, interval
   * and holds now, every write changing its declaration or digest, how many writes
   * left a rule's health `error` — and how many leases of it this store took.
   */
  history(name: string) {
    const group = [...this.state.groups.values()].find((g) => g.name === name);
    const history = this.historyOf(name);
    return {
      digest: group?.digest ?? "",
      intervalMs: group?.intervalMs ?? 0,
      holds: group?.declaration ? [...group.declaration.holds].sort((a: any, b: any) => a.generation - b.generation).map((hold: any) => hold.digest) : [],
      writes: clone(history.declarationWrites),
      errorWrites: history.errorWrites,
      leased: this.leases.get(name) ?? 0,
    };
  }

  /** A group's row and series as the store holds them now. */
  read(name: string) {
    const group = [...this.state.groups.values()].find((g) => g.name === name);
    const series = group ? [...this.state.series.values()].filter((s) => s.group === group.id) : [];
    return { group: group && clone(group), series: clone(series) };
  }

  snapshot() {
    return {};
  }
}

function durationMillis(value: unknown): number {
  if (isCelDuration(value)) return Number(durationNanos(value) / 1_000_000n);
  if (typeof value === "number") return value;
  throw new Error(`'hold' is ${typeof value}, not a duration`);
}

export const Store = {
  async create(resource: any, ctx: any) {
    return new MemoryStore(ctx, {
      file: resource.file === undefined ? undefined : String(resource.file),
      reset: resource.reset === true,
      shared: resource.shared,
      holdMs: resource.hold === undefined ? undefined : durationMillis(resource.hold),
    });
  },
};

class FeedInstance {
  samples: unknown[] = [];
  fail = false;
  /** Its sources hold every call until the call is cancelled. */
  hang = false;
  /** Calls held by `hang` so far. */
  hung = 0;
  readonly writes: { time: number; samples: unknown[] }[] = [];
  snapshot() {
    return {};
  }
}

export const Feed = { create: async () => new FeedInstance() };

export const SetFeed = {
  async create(resource: any, ctx: any) {
    const feed = ctx.resolveRef(resource.feed, (v: unknown): v is FeedInstance => v instanceof FeedInstance, () => "feed", "Feed");
    return {
      async invoke(inputs: any) {
        feed.samples = structuredClone(inputs.samples ?? []);
        feed.fail = inputs.fail === true;
        feed.hang = inputs.hang === true;
        return {};
      },
    };
  },
};

export const FeedSource = {
  async create(resource: any, ctx: any) {
    const feed = ctx.resolveRef(resource.feed, (v: unknown): v is FeedInstance => v instanceof FeedInstance, () => "feed", "Feed");
    return {
      async invoke(inputs: any, invokeCtx: any) {
        if (feed.hang) {
          feed.hung++;
          await new Promise<void>((resolve) => invokeCtx.cancellation.onCancelled(() => resolve()));
          invokeCtx.cancellation.throwIfCancelled();
        }
        if (feed.fail) throw new InvokeError("FEED_FAILED", "the feed is set to fail");
        const scale = typeof inputs.scale === "number" ? inputs.scale : 1;
        return { samples: feed.samples.map((s: any) => ({ labels: s.labels, value: s.value * scale })) };
      },
    };
  },
};

const isFeed = (v: unknown): v is FeedInstance => v instanceof FeedInstance;

export const FeedRecord = {
  async create(resource: any, ctx: any) {
    const feed = ctx.resolveRef(resource.feed, isFeed, () => "feed", "Feed");
    return {
      async invoke(inputs: any) {
        const samples: unknown[] = [];
        if (Array.isArray(inputs.samples)) samples.push(...inputs.samples);
        else for await (const sample of inputs.samples) samples.push(sample);
        feed.samples = plain(samples);
        feed.writes.push({ time: timestampMillis(inputs.time), samples: plain(samples) });
        return {};
      },
    };
  },
};

export const FeedWrites = {
  async create(resource: any, ctx: any) {
    const feed = ctx.resolveRef(resource.feed, isFeed, () => "feed", "Feed");
    return { invoke: async () => ({ writes: structuredClone(feed.writes) }) };
  },
};

export const AwaitHang = {
  async create(resource: any, ctx: any) {
    const feed = ctx.resolveRef(resource.feed, isFeed, () => "feed", "Feed");
    return {
      async invoke() {
        // Polling time, as AwaitEvaluation counts it.
        let remaining = 10_000;
        let polled = Date.now();
        while (feed.hung === 0) {
          const now = Date.now();
          remaining -= Math.min(now - polled, 100);
          polled = now;
          if (remaining <= 0) throw new Error("no source of the feed was called within 10s");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return {};
      },
    };
  },
};

class InboxInstance {
  calls = 0;
  readonly accepted: unknown[] = [];

  constructor(private readonly failFirst: number) {}

  async invoke(inputs: any) {
    this.calls++;
    if (this.calls <= this.failFirst) throw new InvokeError("INBOX_UNAVAILABLE", `call ${this.calls} of the first ${this.failFirst} fails`);
    this.accepted.push(plain(inputs));
    return {};
  }

  snapshot() {
    return {};
  }
}

/** Inputs as plain data: an instant as its milliseconds, a stream as its items. */
function plain(value: any): any {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(plain);
  if (isCelTimestamp(value)) return timestampMillis(value);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
}

export const Inbox = {
  async create(resource: any) {
    return new InboxInstance(resource.failFirst ?? 0);
  },
};

export const Received = {
  async create(resource: any, ctx: any) {
    const inbox = ctx.resolveRef(resource.inbox, (v: unknown): v is InboxInstance => v instanceof InboxInstance, () => "inbox", "Inbox");
    return {
      async invoke() {
        return { calls: inbox.calls, accepted: structuredClone(inbox.accepted) };
      },
    };
  },
};

export const History = {
  async create(resource: any, ctx: any) {
    const store = ctx.resolveRef(resource.store, (v: unknown): v is MemoryStore => v instanceof MemoryStore, () => "store", "Store");
    return { invoke: async (inputs: { group: string }) => store.history(inputs.group) };
  },
};

export const AwaitEvaluation = {
  async create(resource: any, ctx: any) {
    const store = ctx.resolveRef(resource.store, (v: unknown): v is MemoryStore => v instanceof MemoryStore, () => "store", "Store");
    return {
      async invoke(inputs: { group: string }) {
        const after = timestampMillis(ctx.now());
        // Polling time, not wall time: a loop another kernel in the process stalls
        // spends at most one poll's worth, since the evaluator could not run either.
        let remaining = 10_000;
        let polled = Date.now();
        for (;;) {
          const { group, series } = store.read(inputs.group);
          if (group?.lastEvaluation && group.lastEvaluation.at > after) {
            return {
              at: group.lastEvaluation.at,
              rules: group.rules.map((r: any) => ({ name: r.name, enabled: r.enabled, health: r.health, lastError: r.lastError })),
              series: series
                .map((s: any) => ({ rule: s.rule, labels: s.labels, annotations: s.annotations, state: s.state, value: s.value, activeAt: s.activeAt, firedAt: s.firedAt ?? -1 }))
                .sort((a: any, b: any) => {
                  const x = `${a.rule}\n${JSON.stringify(a.labels)}`;
                  const y = `${b.rule}\n${JSON.stringify(b.labels)}`;
                  return x < y ? -1 : x > y ? 1 : 0;
                }),
            };
          }
          const now = Date.now();
          remaining -= Math.min(now - polled, 100);
          polled = now;
          if (remaining <= 0) throw new Error(`group "${inputs.group}" was not evaluated within 10s`);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      },
    };
  },
};
