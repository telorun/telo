import { createHash } from "node:crypto";
import { InvokeError, isCancellationError, isSuspension, type Clock } from "@telorun/sdk";
import type { KvStore, VersionedValue } from "@telorun/kv-store";

export const ERR_CRAWL_STATE_UNAVAILABLE = "ERR_CRAWL_STATE_UNAVAILABLE";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Robots rules are kept at most 24 hours (RFC 9309 §2.4). */
export const ROBOTS_TTL_MS = DAY_MS;
/** Run counts and page validators outlive a run by a month. */
const RECORD_TTL_MS = 30 * DAY_MS;
/** A conditional write losing this many times in a row is a store fault. */
const MAX_CONTENTION = 64;
/** The cap on the jittered wait after a lost conditional write. */
const MAX_BACKOFF_MS = 50;
/** The soonest an entry deferred behind a request in flight looks again. */
export const RECHECK_MS = 100;

export const OUTCOMES = [
  "handled",
  "unchanged",
  "skipped",
  "disallowed",
  "httpError",
  "limited",
  "failed",
  "redirected",
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export type RunCounts = Record<Outcome, number> & { fetched: number };

export interface RobotsRecord {
  readonly rules: unknown;
  readonly fetchedAt: number;
}

export interface PageRecord {
  readonly etag?: string;
  readonly lastModified?: string;
  readonly fetchedAt: number;
  readonly links: readonly string[];
}

/** A lane no request holds: the next may start at `free`. */
interface FreeLane {
  readonly holder: null;
  readonly free: number;
}

/** A lane a request holds; past `leaseUntil` its holder is taken to have crashed. */
interface HeldLane {
  readonly holder: string;
  readonly startedAt: number;
  readonly leaseUntil: number;
}

type Lane = FreeLane | HeldLane;

export interface HostRecord {
  readonly lanes: readonly Lane[];
  /** The latest slot reserved for a deferred entry. */
  readonly tail: number;
  /** How long a request to the host has been taking, smoothed; null before the first. */
  readonly fetchMs: number | null;
}

/** The pacing a host gets: `lanes` requests in flight, each lane free `spacingMs`
 *  after its response, a held lane reclaimed `leaseMs` after it was taken. */
export interface Pacing {
  readonly lanes: number;
  readonly spacingMs: number;
  readonly leaseMs: number;
}

export type LaneAnswer = { readonly acquired: true } | { readonly acquired: false; readonly notBefore: number };

/**
 * Decides one arrival at a host. A lane is taken when one is free and either the
 * entry holds a reservation or no reservation is outstanding (`tail` has passed),
 * so a reserved entry is never overtaken by a newcomer. Otherwise the entry is given
 * a slot: a reserved one the moment a lane is next expected free, keeping its
 * reservation; a newcomer that moment or one step after the latest reservation,
 * whichever is later, a step being the expected time a lane takes per request
 * divided by the lanes.
 */
export function decideLane(
  current: HostRecord | undefined,
  holder: string,
  reserved: boolean,
  now: number,
  pacing: Pacing,
): { record: HostRecord; answer: LaneAnswer } {
  const lanes = settled(current?.lanes ?? [], pacing.lanes, now);
  const tail = current?.tail ?? 0;
  const fetchMs = current?.fetchMs ?? null;
  const free = freeLaneIndex(lanes, now);
  if (free >= 0 && (reserved || tail <= now)) {
    const taken: HeldLane = { holder, startedAt: now, leaseUntil: now + pacing.leaseMs };
    return {
      record: { lanes: lanes.map((lane, i) => (i === free ? taken : lane)), tail, fetchMs },
      answer: { acquired: true },
    };
  }
  const opens = nextOpening(lanes, now, pacing.spacingMs, fetchMs ?? 0);
  const step = (pacing.spacingMs + (fetchMs ?? 0)) / pacing.lanes;
  const at = Math.ceil(reserved ? opens : Math.max(opens, tail + step));
  return { record: { lanes, tail: Math.max(tail, at), fetchMs }, answer: { acquired: false, notBefore: at } };
}

/** Frees the lane `holder` holds from `end + spacingMs` and folds the request's
 *  duration into the host's estimate; a reclaimed lane is left as it is. */
export function releasedLane(
  current: HostRecord | undefined,
  holder: string,
  end: number,
  spacingMs: number,
): HostRecord | undefined {
  const lane = current?.lanes.find((candidate): candidate is HeldLane => candidate.holder === holder);
  if (!current || !lane) return undefined;
  const took = Math.max(0, end - lane.startedAt);
  return {
    lanes: current.lanes.map((candidate) => (candidate === lane ? { holder: null, free: end + spacingMs } : candidate)),
    tail: current.tail,
    fetchMs: current.fetchMs === null ? took : Math.round(current.fetchMs * 0.75 + took * 0.25),
  };
}

/**
 * The crawl's shared state over a `KvStore.Store`, every key under one prefix (the
 * frontier queue's durable name). Every write is conditional, so replicas sharing
 * the store agree on host slots, the page budget and the counts.
 */
export class CrawlState {
  constructor(
    private readonly store: KvStore,
    private readonly prefix: string,
    private readonly clock: Clock,
  ) {}

  async robots(origin: string, now: number): Promise<RobotsRecord | undefined> {
    const found = (await this.read(this.key("robots", origin))) as RobotsRecord | undefined;
    return found && now - found.fetchedAt < ROBOTS_TTL_MS ? found : undefined;
  }

  async putRobots(origin: string, record: RobotsRecord): Promise<void> {
    await this.update(this.key("robots", origin), ROBOTS_TTL_MS, () => ({ value: record, result: undefined }));
  }

  async page(url: string): Promise<PageRecord | undefined> {
    return (await this.read(this.key("page", digest(url)))) as PageRecord | undefined;
  }

  async putPage(url: string, record: PageRecord): Promise<void> {
    await this.update(this.key("page", digest(url)), RECORD_TTL_MS, () => ({ value: record, result: undefined }));
  }

  async counts(run: string): Promise<RunCounts> {
    return withZeros((await this.read(this.key("run", run))) as Partial<RunCounts> | undefined);
  }

  /**
   * Counts an entry's outcome once: the entry's marker records the outcome it is
   * counted under, so a redelivered entry ending the same way counts nothing and
   * one ending another way (a requeued dead entry) moves its count. Returns the
   * run's counts.
   */
  async count(run: string, entry: string, outcome: Outcome): Promise<RunCounts> {
    const previous = await this.update<{ outcome: Outcome }, Outcome | null | "same">(
      this.key("outcome", run, entry),
      RECORD_TTL_MS,
      (current) =>
        current?.outcome === outcome ? { result: "same" } : { value: { outcome }, result: current?.outcome ?? null },
    );
    if (previous === "same") return this.counts(run);
    return this.update<Partial<RunCounts>, RunCounts>(this.key("run", run), RECORD_TTL_MS, (current) => {
      const counts = withZeros(current);
      const next = { ...counts, [outcome]: counts[outcome] + 1 };
      if (previous !== null) next[previous] = Math.max(0, next[previous] - 1);
      return { value: next, result: next };
    });
  }

  /** The page fetches the run has taken. */
  async fetched(run: string): Promise<number> {
    return (await this.counts(run)).fetched;
  }

  /**
   * Takes one of the run's `max` page fetches for an entry's attempt; false when
   * every one is taken. The attempt keeps what it took across its deferrals.
   */
  async takeFetch(run: string, entry: string, attempt: number, max: number): Promise<boolean> {
    const marker = this.key("fetch", run, entry, String(attempt));
    if (await this.read(marker)) return true;
    const taken = await this.update<Partial<RunCounts>, boolean>(this.key("run", run), RECORD_TTL_MS, (current) => {
      const counts = withZeros(current);
      if (counts.fetched >= max) return { result: false };
      return { value: { ...counts, fetched: counts.fetched + 1 }, result: true };
    });
    if (taken) await this.update(marker, RECORD_TTL_MS, () => ({ value: true, result: undefined }));
    return taken;
  }

  /**
   * Claims a lane of `host` for `entry`'s request by `holder`, or answers the slot
   * the entry is to come back at, reserved for it (see `decideLane`).
   */
  async acquireLane(host: string, entry: string, holder: string, now: number, pacing: Pacing): Promise<LaneAnswer> {
    const reservationKey = this.key("slot", host, entry);
    const reservation = await this.guard(() => this.store.get(reservationKey));
    const answer = await this.update<HostRecord, LaneAnswer>(
      this.key("host", host),
      (record) => hostTtl(record, now, pacing),
      (current) => {
        const { record, answer } = decideLane(current, holder, reservation !== null, now, pacing);
        return { value: record, result: answer };
      },
    );
    if (answer.acquired) {
      if (reservation) await this.guard(() => this.store.compareAndDelete(reservationKey, reservation.version));
    } else {
      const ttl = answer.notBefore - now + HOUR_MS + pacing.leaseMs;
      await this.update(reservationKey, ttl, () => ({ value: { at: answer.notBefore }, result: undefined }));
    }
    return answer;
  }

  /** Frees the lane `holder` holds from `end + spacingMs`; a reclaimed lane frees nothing. */
  async releaseLane(host: string, holder: string, end: number, pacing: Pacing): Promise<void> {
    await this.update<HostRecord, void>(
      this.key("host", host),
      (record) => hostTtl(record, end, pacing),
      (current) => {
        const next = releasedLane(current, holder, end, pacing.spacingMs);
        return next ? { value: next, result: undefined } : { result: undefined };
      },
    );
  }

  private key(...parts: string[]): string {
    return [this.prefix, ...parts].join("/");
  }

  private async read(key: string): Promise<unknown> {
    const found = await this.guard(() => this.store.get(key));
    return found?.value;
  }

  /** A compare-and-set loop: `change` sees the current value and answers the
   *  next one (or none, to write nothing) and what the caller gets. A lost write
   *  waits a jittered, growing moment before reading again. */
  private async update<T, R>(
    key: string,
    ttlMs: number | ((value: T) => number),
    change: (current: T | undefined) => { value?: T; result: R },
  ): Promise<R> {
    for (let attempt = 0; attempt < MAX_CONTENTION; attempt++) {
      if (attempt > 0) await backoff(this.clock, attempt);
      const found: VersionedValue | null = await this.guard(() => this.store.get(key));
      const next = change(found?.value as T | undefined);
      if (!("value" in next)) return next.result;
      const value = next.value as T;
      const ttl = typeof ttlMs === "function" ? ttlMs(value) : ttlMs;
      const written = await this.guard(() =>
        found ? this.store.compareAndSet(key, found.version, value, ttl) : this.store.putIfAbsent(key, value, ttl),
      );
      if (written) return next.result;
    }
    throw new InvokeError(
      ERR_CRAWL_STATE_UNAVAILABLE,
      `The crawl state store lost ${MAX_CONTENTION} conditional writes in a row on '${key}'.`,
    );
  }

  private async guard<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      if (isCancellationError(err) || isSuspension(err)) throw err;
      throw new InvokeError(
        ERR_CRAWL_STATE_UNAVAILABLE,
        `The crawl state store failed: ${err instanceof Error ? err.message : String(err)}`,
        undefined,
        { cause: err },
      );
    }
  }
}

function backoff(clock: Clock, attempt: number): Promise<void> {
  const cap = Math.min(MAX_BACKOFF_MS, 2 ** attempt);
  return new Promise((resolve) => clock.schedule(Math.random() * cap, resolve));
}

function withZeros(counts: Partial<RunCounts> | undefined): RunCounts {
  const zero = { fetched: counts?.fetched ?? 0 } as RunCounts;
  for (const outcome of OUTCOMES) zero[outcome] = counts?.[outcome] ?? 0;
  return zero;
}

/** The host's lanes at `now`: a lapsed claim reclaimed, sized to `count`, held lanes kept first. */
function settled(lanes: readonly Lane[], count: number, now: number): Lane[] {
  const live = lanes.map((lane): Lane =>
    lane.holder !== null && lane.leaseUntil <= now ? { holder: null, free: lane.leaseUntil } : lane,
  );
  const kept = live.sort((a, b) => Number(b.holder !== null) - Number(a.holder !== null)).slice(0, count);
  while (kept.length < count) kept.push({ holder: null, free: 0 });
  return kept;
}

function freeLaneIndex(lanes: readonly Lane[], now: number): number {
  let found = -1;
  lanes.forEach((lane, i) => {
    if (lane.holder !== null || lane.free > now) return;
    const best = lanes[found] as FreeLane | undefined;
    if (!best || lane.free < best.free) found = i;
  });
  return found;
}

/** When a lane is next expected free: a free lane at its own time, a held one once
 *  its request has taken the host's usual time plus the spacing, and never sooner
 *  than `RECHECK_MS` from now while every lane is held. */
function nextOpening(lanes: readonly Lane[], now: number, spacingMs: number, fetchMs: number): number {
  let soonest = Infinity;
  for (const lane of lanes) {
    const opens =
      lane.holder === null
        ? Math.max(lane.free, now)
        : Math.max(now + RECHECK_MS, Math.max(lane.startedAt + fetchMs, now) + spacingMs);
    soonest = Math.min(soonest, opens);
  }
  return soonest;
}

/** A host record outlives every slot it reserved and every claim it holds. */
function hostTtl(record: HostRecord, now: number, pacing: Pacing): number {
  return HOUR_MS + pacing.leaseMs + pacing.spacingMs + Math.max(0, record.tail - now);
}

function digest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
