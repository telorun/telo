import { InvokeError, isCancellationError, isSuspension, type Clock } from "@telorun/sdk";
import type { KvStore, VersionedValue } from "@telorun/kv-store";

export const ERR_CRAWL_STATE_UNAVAILABLE = "ERR_CRAWL_STATE_UNAVAILABLE";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Robots rules are kept at most 24 hours (RFC 9309 §2.4). */
export const ROBOTS_TTL_MS = DAY_MS;
/** A page record lives at least this long, longer for a site crawled less often. */
export const PAGE_RECORD_TTL_MS = 30 * DAY_MS;
/** A conditional write losing this many times in a row is a store fault. */
const MAX_CONTENTION = 64;
/** The cap on the jittered wait after a lost conditional write. */
const MAX_BACKOFF_MS = 50;
/** The soonest an entry deferred behind a request in flight looks again. */
export const RECHECK_MS = 100;

export interface RobotsRecord {
  readonly rules: unknown;
  readonly fetchedAt: number;
}

/** A link a page offered, as kept in its page record. */
export interface StoredLink {
  readonly url: string;
  readonly text: string;
  readonly rel: readonly string[];
  readonly nofollow: boolean;
  /** What following the link sends, when `links` gave it a body. */
  readonly body?: string;
  readonly contentType?: string;
}

/** What a URL that answered with a file last said about it, so a 304 or a 404 can be recorded against its row. */
export interface FileFacts {
  readonly mediaType: string;
  readonly size: number | null;
  readonly fileName: string | null;
}

/** What one site last decided about one URL, used only while `digest` equals the site's result digest. */
export interface PageRecord {
  readonly digest: string;
  readonly etag?: string;
  readonly lastModified?: string;
  readonly fetchedAt: number;
  /** The links the page's chain kept; null when they were cut by `maxDepth` or a spent filter budget. */
  readonly links: readonly StoredLink[] | null;
  /** Present when the URL answered with a file rather than a page. */
  readonly file?: FileFacts;
}

/** A link filter's saved answer for one link. */
export interface LinkDecision {
  readonly follow: boolean;
  readonly renewedAt: number;
}

/** Why a host's robots.txt could not be read through one route. */
export interface RobotsUnreachable {
  readonly reason: "unreachable" | "proxy";
  readonly proxy: string | null;
  readonly proxyStatus: number | null;
  readonly at: number;
}

/** An unreachable robots.txt is remembered per route this long. */
export const ROBOTS_UNREACHABLE_TTL_MS = 60_000;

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
  /** The pacing each site crawling the host asks for, by site id, until it lapses. */
  readonly demands?: Readonly<Record<string, Demand>>;
}

/** The pacing one site asks of a host, stamped as it takes a lane. */
export interface Demand {
  readonly delayMs: number;
  readonly concurrency: number;
  readonly until: number;
}

/** What a host's pacing is computed from: the crawler's floor, robots.txt's Crawl-delay
 *  and the arriving site's own demand; every live demand stamped on the host joins them. */
export interface PacingBase {
  readonly floorDelayMs: number;
  readonly floorConcurrency: number;
  readonly robotsDelayMs: number;
  readonly leaseMs: number;
  readonly site: string;
  readonly demand: { readonly delayMs: number; readonly concurrency: number };
}

/** A site's demand outlives the lease of the lane it took by this much. */
export const DEMAND_GRACE_MS = 60_000;

/**
 * The strictest pacing asked of a host at `now`: the largest delay and the smallest
 * concurrency among the floor, robots.txt, the arriving site and every live demand.
 */
export function effectivePacing(record: HostRecord | undefined, base: PacingBase, now: number): Pacing {
  let spacingMs = Math.max(base.floorDelayMs, base.robotsDelayMs, base.demand.delayMs);
  let lanes = Math.min(base.floorConcurrency, base.demand.concurrency);
  for (const [site, demand] of Object.entries(record?.demands ?? {})) {
    if (site === base.site || demand.until <= now) continue;
    spacingMs = Math.max(spacingMs, demand.delayMs);
    lanes = Math.min(lanes, demand.concurrency);
  }
  return { lanes: Math.max(1, lanes), spacingMs, leaseMs: base.leaseMs };
}

/** The host's demands at `now` with the arriving site's stamped. */
function stampedDemands(record: HostRecord | undefined, base: PacingBase, now: number): Record<string, Demand> {
  const live: Record<string, Demand> = {};
  for (const [site, demand] of Object.entries(record?.demands ?? {})) if (demand.until > now) live[site] = demand;
  live[base.site] = { ...base.demand, until: now + base.leaseMs + DEMAND_GRACE_MS };
  return live;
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
  const demands = current?.demands;
  const free = freeLaneIndex(lanes, now);
  if (free >= 0 && (reserved || tail <= now)) {
    const taken: HeldLane = { holder, startedAt: now, leaseUntil: now + pacing.leaseMs };
    return {
      record: { lanes: lanes.map((lane, i) => (i === free ? taken : lane)), tail, fetchMs, ...(demands ? { demands } : {}) },
      answer: { acquired: true },
    };
  }
  const opens = nextOpening(lanes, now, pacing.spacingMs, fetchMs ?? 0);
  const step = (pacing.spacingMs + (fetchMs ?? 0)) / pacing.lanes;
  const at = Math.ceil(reserved ? opens : Math.max(opens, tail + step));
  return {
    record: { lanes, tail: Math.max(tail, at), fetchMs, ...(demands ? { demands } : {}) },
    answer: { acquired: false, notBefore: at },
  };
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
    ...(current.demands ? { demands: current.demands } : {}),
  };
}

/**
 * The crawl's shared state over a `KvStore.Store`, every key under one prefix
 * (`crawl/<crawler name>`): host pacing, robots rules and their failures per
 * route, and each site's page records and link filter decisions. Every write is
 * conditional, so replicas sharing the store agree on host slots.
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

  async page(site: string, urlKey: string): Promise<PageRecord | undefined> {
    return (await this.read(this.key(site, "page", urlKey))) as PageRecord | undefined;
  }

  async putPage(site: string, urlKey: string, record: PageRecord, ttlMs: number): Promise<void> {
    await this.update(this.key(site, "page", urlKey), ttlMs, () => ({ value: record, result: undefined }));
  }

  /** The filter's saved decision on the link whose digest is `linkKey`. */
  async decision(site: string, linkKey: string): Promise<LinkDecision | undefined> {
    return (await this.read(this.key(site, "link", linkKey))) as LinkDecision | undefined;
  }

  async putDecision(site: string, linkKey: string, decision: LinkDecision, ttlMs: number): Promise<void> {
    await this.update(this.key(site, "link", linkKey), ttlMs, () => ({ value: decision, result: undefined }));
  }

  /** Why `origin`'s robots.txt could not be read through `route`, while that is fresh. */
  async robotsUnreachable(origin: string, route: string, now: number): Promise<RobotsUnreachable | undefined> {
    const found = (await this.read(this.key("robots", origin, "unreachable", route))) as RobotsUnreachable | undefined;
    return found && now - found.at < ROBOTS_UNREACHABLE_TTL_MS ? found : undefined;
  }

  async putRobotsUnreachable(origin: string, route: string, record: RobotsUnreachable): Promise<void> {
    await this.update(this.key("robots", origin, "unreachable", route), ROBOTS_UNREACHABLE_TTL_MS, () => ({ value: record, result: undefined }));
  }

  /**
   * Claims a lane of `host` for `entry`'s request by `holder` under the strictest
   * pacing asked of the host, stamping the site's demand, or answers the slot the
   * entry is to come back at, reserved for it (see `decideLane`).
   */
  async acquireLane(host: string, entry: string, holder: string, now: number, base: PacingBase): Promise<LaneAnswer> {
    const reservationKey = this.key("slot", host, entry);
    const reservation = await this.guard(() => this.store.get(reservationKey));
    let leaseMs = base.leaseMs;
    const answer = await this.update<HostRecord, LaneAnswer>(
      this.key("host", host),
      (record) => hostTtl(record, now, leaseMs),
      (current) => {
        const pacing = effectivePacing(current, base, now);
        leaseMs = pacing.leaseMs + pacing.spacingMs;
        const { record, answer } = decideLane(current, holder, reservation !== null, now, pacing);
        const value = answer.acquired ? { ...record, demands: stampedDemands(current, base, now) } : record;
        return { value, result: answer };
      },
    );
    if (answer.acquired) {
      if (reservation) await this.guard(() => this.store.compareAndDelete(reservationKey, reservation.version));
    } else {
      const ttl = answer.notBefore - now + HOUR_MS + base.leaseMs;
      await this.update(reservationKey, ttl, () => ({ value: { at: answer.notBefore }, result: undefined }));
    }
    return answer;
  }

  /** Frees the lane `holder` holds from `end` plus the host's strictest spacing; a reclaimed lane frees nothing. */
  async releaseLane(host: string, holder: string, end: number, base: PacingBase): Promise<void> {
    let leaseMs = base.leaseMs;
    await this.update<HostRecord, void>(
      this.key("host", host),
      (record) => hostTtl(record, end, leaseMs),
      (current) => {
        const pacing = effectivePacing(current, base, end);
        leaseMs = pacing.leaseMs + pacing.spacingMs;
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

/** A host record outlives every slot it reserved, every claim it holds and every demand stamped on it. */
function hostTtl(record: HostRecord, now: number, leaseMs: number): number {
  return HOUR_MS + leaseMs + DEMAND_GRACE_MS + Math.max(0, record.tail - now);
}
