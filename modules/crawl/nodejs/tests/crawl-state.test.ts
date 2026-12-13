import { HOST_CLOCK } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import type { KvStore, VersionedValue } from "@telorun/kv-store";
import { CrawlState, decideLane, releasedLane, type HostRecord, type Pacing } from "../src/crawl-state.js";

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

describe("CrawlState", () => {
  it("lets a reserved entry take a lane a newcomer may not while reservations are outstanding", async () => {
    const state = new CrawlState(memoryStore(), "crawl/q", HOST_CLOCK);
    const pacing: Pacing = { lanes: 1, spacingMs: 1000, leaseMs: 30_000 };
    expect(await state.acquireLane("acme.example", "a", "a/0", 0, pacing)).toEqual({ acquired: true });
    expect(await state.acquireLane("acme.example", "b", "b/10", 10, pacing)).toEqual({ acquired: false, notBefore: 1010 });
    expect(await state.acquireLane("acme.example", "c", "c/20", 20, pacing)).toEqual({ acquired: false, notBefore: 2010 });
    await state.releaseLane("acme.example", "a/0", 50, pacing);
    expect(await state.acquireLane("acme.example", "d", "d/1100", 1100, pacing)).toEqual({ acquired: false, notBefore: 3060 });
    expect(await state.acquireLane("acme.example", "b", "b/1100", 1100, pacing)).toEqual({ acquired: true });
  });

  it("counts an entry once under its latest outcome", async () => {
    const state = new CrawlState(memoryStore(), "crawl/q", HOST_CLOCK);
    await state.count("r1", "e1", "handled");
    await state.count("r1", "e1", "handled");
    expect((await state.counts("r1")).handled).toBe(1);
    const moved = await state.count("r1", "e1", "failed");
    expect([moved.handled, moved.failed]).toEqual([0, 1]);
  });

  it("keeps an attempt's page budget across its deferrals and refuses past the limit", async () => {
    const state = new CrawlState(memoryStore(), "crawl/q", HOST_CLOCK);
    expect(await state.takeFetch("r1", "e1", 1, 1)).toBe(true);
    expect(await state.takeFetch("r1", "e1", 1, 1)).toBe(true);
    expect(await state.takeFetch("r1", "e2", 1, 1)).toBe(false);
    expect(await state.fetched("r1")).toBe(1);
  });

  it("writes through lost conditional writes", async () => {
    const state = new CrawlState(memoryStore(3), "crawl/q", HOST_CLOCK);
    await state.count("r1", "e1", "handled");
    await state.count("r1", "e2", "handled");
    expect((await state.counts("r1")).handled).toBe(2);
  });
});
