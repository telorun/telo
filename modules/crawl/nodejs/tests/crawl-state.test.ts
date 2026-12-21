import { HOST_CLOCK } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import type { KvStore, VersionedValue } from "@telorun/kv-store";
import { CrawlState, decideLane, effectivePacing, releasedLane, type HostRecord, type Pacing, type PacingBase } from "../src/crawl-state.js";

/** An in-memory store whose first `losses` conditional writes lose. */
function memoryStore(losses = 0): KvStore {
  const records = new Map<string, VersionedValue>();
  let version = 0;
  let toLose = losses;
  const write = (key: string, value: unknown) => {
    const written = { value: structuredClone(value), version: String(++version) };
    records.set(key, written);
    return written;
  };
  return {
    get: async (key) => records.get(key) ?? null,
    putIfAbsent: async (key, value) => (records.has(key) ? null : write(key, value)),
    compareAndSet: async (key, expected, value) => {
      if (toLose > 0) {
        toLose--;
        return null;
      }
      return records.get(key)?.version === expected ? write(key, value) : null;
    },
    compareAndDelete: async (key, expected) => records.get(key)?.version === expected && records.delete(key),
  };
}

describe("host slots", () => {
  const twoLanes: Pacing = { lanes: 2, spacingMs: 1000, leaseMs: 30_000 };
  const arrive = (record: HostRecord | undefined, holder: string, now: number, reserved = false, pacing = twoLanes) =>
    decideLane(record, holder, reserved, now, pacing);

  it("defers an arrival behind requests in flight by the spacing, never by the lease", () => {
    let record = arrive(undefined, "a", 0).record;
    record = arrive(record, "b", 0).record;
    const third = arrive(record, "c", 0);
    expect(third.answer).toEqual({ acquired: false, notBefore: 1000 });
    expect(arrive(third.record, "d", 0).answer).toEqual({ acquired: false, notBefore: 1500 });
  });

  it("keeps a reserved entry's place when its lane frees later than predicted", () => {
    let record = arrive(undefined, "a", 0).record;
    record = arrive(record, "b", 0).record;
    record = arrive(record, "c", 0).record;
    record = arrive(record, "d", 0).record;
    record = releasedLane(record, "a", 300, 1000)!;
    const early = arrive(record, "c", 1000, true);
    expect(early.answer).toEqual({ acquired: false, notBefore: 1300 });
    expect(arrive(early.record, "c", 1300, true).answer).toEqual({ acquired: true });
  });

  it("reclaims a lane whose holder outlived its lease", () => {
    const pacing: Pacing = { lanes: 1, spacingMs: 0, leaseMs: 30_000 };
    const record = arrive(undefined, "crashed", 0, false, pacing).record;
    expect(arrive(record, "next", 29_999, false, pacing).answer.acquired).toBe(false);
    expect(arrive(record, "next", 30_000, false, pacing).answer).toEqual({ acquired: true });
  });
});

describe("host pacing", () => {
  const base = (site: string, delayMs: number, concurrency = 1): PacingBase => ({
    floorDelayMs: 0,
    floorConcurrency: 2,
    robotsDelayMs: 0,
    leaseMs: 30_000,
    site,
    demand: { delayMs, concurrency },
  });

  it("gives a host the strictest pace of the floor, robots.txt and every live site demand", () => {
    const record: HostRecord = {
      lanes: [],
      tail: 0,
      fetchMs: null,
      demands: { strict: { delayMs: 10_000, concurrency: 1, until: 5_000 } },
    };
    expect(effectivePacing(record, base("lax", 0, 2), 1_000)).toEqual({ lanes: 1, spacingMs: 10_000, leaseMs: 30_000 });
    expect(effectivePacing(record, { ...base("lax", 0, 2), robotsDelayMs: 12_000 }, 1_000).spacingMs).toBe(12_000);
  });

  it("returns a host to the floor once a strict site's demand lapses", () => {
    const record: HostRecord = { lanes: [], tail: 0, fetchMs: null, demands: { strict: { delayMs: 10_000, concurrency: 1, until: 5_000 } } };
    expect(effectivePacing(record, base("lax", 0, 2), 5_000)).toEqual({ lanes: 2, spacingMs: 0, leaseMs: 30_000 });
  });
});

describe("CrawlState", () => {
  it("lets a reserved entry take a lane a newcomer may not while reservations are outstanding", async () => {
    const state = new CrawlState(memoryStore(), "crawl/q", HOST_CLOCK);
    const pacing: PacingBase = {
      floorDelayMs: 1000,
      floorConcurrency: 1,
      robotsDelayMs: 0,
      leaseMs: 30_000,
      site: "sit_a",
      demand: { delayMs: 1000, concurrency: 1 },
    };
    expect(await state.acquireLane("acme.example", "a", "a/0", 0, pacing)).toEqual({ acquired: true });
    expect(await state.acquireLane("acme.example", "b", "b/10", 10, pacing)).toEqual({ acquired: false, notBefore: 1010 });
    expect(await state.acquireLane("acme.example", "c", "c/20", 20, pacing)).toEqual({ acquired: false, notBefore: 2010 });
    await state.releaseLane("acme.example", "a/0", 50, pacing);
    expect(await state.acquireLane("acme.example", "d", "d/1100", 1100, pacing)).toEqual({ acquired: false, notBefore: 3060 });
    expect(await state.acquireLane("acme.example", "b", "b/1100", 1100, pacing)).toEqual({ acquired: true });
  });

  it("paces a lax site's request behind a strict site's on the same host", async () => {
    const state = new CrawlState(memoryStore(), "crawl/q", HOST_CLOCK);
    const lane = (site: string, delayMs: number): PacingBase => ({
      floorDelayMs: 0,
      floorConcurrency: 1,
      robotsDelayMs: 0,
      leaseMs: 30_000,
      site,
      demand: { delayMs, concurrency: 1 },
    });
    expect(await state.acquireLane("acme.example", "s1", "s1/0", 0, lane("strict", 10_000))).toEqual({ acquired: true });
    await state.releaseLane("acme.example", "s1/0", 100, lane("strict", 10_000));
    expect(await state.acquireLane("acme.example", "l1", "l1/200", 200, lane("lax", 0))).toEqual({ acquired: false, notBefore: 10_100 });
  });

  it("writes through lost conditional writes", async () => {
    const state = new CrawlState(memoryStore(3), "crawl/q", HOST_CLOCK);
    await state.putRobots("https://acme.example", { rules: { allow: true }, fetchedAt: 0 });
    expect(await state.robots("https://acme.example", 1)).toEqual({ rules: { allow: true }, fetchedAt: 0 });
  });
});
