import { type CelTimestamp, celTimestampFromMillis, ManualClock, type ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { store as memoryStore } from "../../../kv-store-memory/nodejs/src/store.js";
import { KeyedClaim, type KvStore } from "../src/index.js";

const TTL = 30_000;
const START = Date.UTC(2030, 0, 1);

/** The in-process backend, whose records lapse on `clock`. */
const storeOn = (clock: ManualClock): Promise<KvStore> =>
  memoryStore.create({ metadata: { name: "store" } }, {
    now: () => celTimestampFromMillis(clock.now()) as CelTimestamp,
  } as ResourceContext);

/** `store`, with `next` run once just before its next conditional write lands. */
function interrupted(store: KvStore): KvStore & { next?: () => Promise<unknown> } {
  const interrupt = async () => {
    const next = wrapped.next;
    wrapped.next = undefined;
    await next?.();
  };
  const wrapped: KvStore & { next?: () => Promise<unknown> } = {
    get: (key) => store.get(key),
    putIfAbsent: (key, value, ttlMs) => store.putIfAbsent(key, value, ttlMs),
    async compareAndSet(key, version, value, ttlMs) {
      await interrupt();
      return store.compareAndSet(key, version, value, ttlMs);
    },
    async compareAndDelete(key, version) {
      await interrupt();
      return store.compareAndDelete(key, version);
    },
  };
  return wrapped;
}

type Write = "putIfAbsent" | "compareAndSet" | "compareAndDelete";

/** `store`, whose next `write` lands and is then answered as refused: a client that
 *  re-sends a command after a dropped connection gets that reply to its own write. */
function landsThenRefuses(store: KvStore, write: Write): KvStore {
  let armed = true;
  const refuse = <A extends unknown[], R>(name: Write, refused: R) => async (...args: A): Promise<R> => {
    const result = await (store[name] as (...a: A) => Promise<R>)(...args);
    if (name !== write || !armed) return result;
    armed = false;
    return refused;
  };
  return {
    get: (key) => store.get(key),
    putIfAbsent: refuse("putIfAbsent", null),
    compareAndSet: refuse("compareAndSet", null),
    compareAndDelete: refuse("compareAndDelete", false),
  };
}

describe("KeyedClaim", () => {
  it("takes the claim its own write made when the store reports that write as refused", async () => {
    const clock = new ManualClock(START);
    const claims = new KeyedClaim(landsThenRefuses(await storeOn(clock), "putIfAbsent"), () => clock.now());
    const claim = await claims.claim("k", "a", TTL);
    expect(claim.state).toBe("new");
    expect(await claims.settle("k", claim.token!, "a", 7, TTL)).toEqual({ state: "settled", value: 7 });
  });

  it("frees its own refused write on the next claim when the read after it fails", async () => {
    const clock = new ManualClock(START);
    const landed = landsThenRefuses(await storeOn(clock), "putIfAbsent");
    let failing = true;
    const store: KvStore = {
      ...landed,
      async get(key) {
        if (!failing) return landed.get(key);
        failing = false;
        throw new Error("the store is down");
      },
    };
    const claims = new KeyedClaim(store, () => clock.now());
    await expect(claims.claim("k", "a", TTL)).rejects.toThrow("the store is down");
    expect((await claims.claim("k", "a", TTL)).state).toBe("new");
  });

  it("answers settled when its own settling write is reported as refused", async () => {
    const clock = new ManualClock(START);
    const claims = new KeyedClaim(landsThenRefuses(await storeOn(clock), "compareAndSet"), () => clock.now());
    const { token } = await claims.claim("k", "a", TTL);
    expect(await claims.settle("k", token!, "a", 7, TTL)).toEqual({ state: "settled", value: 7 });
    expect(await claims.read("k")).toEqual({ state: "settled", value: 7 });
  });

  it("renews and releases through a write reported as refused", async () => {
    const clock = new ManualClock(START);
    const renewing = new KeyedClaim(landsThenRefuses(await storeOn(clock), "compareAndSet"), () => clock.now());
    const kept = (await renewing.claim("k", "a", TTL)).token!;
    expect(await renewing.renew("k", kept, TTL)).toEqual({ state: "held", holder: "a" });

    const releasing = new KeyedClaim(landsThenRefuses(await storeOn(clock), "compareAndDelete"), () => clock.now());
    const freed = (await releasing.claim("k", "a", TTL)).token!;
    await releasing.release("k", freed);
    expect(await releasing.read("k")).toEqual({ state: "new" });
  });

  it("refuses to loop on a store that declines every create yet reads the key as absent", async () => {
    const clock = new ManualClock(START);
    const store: KvStore = {
      get: async () => null,
      putIfAbsent: async () => null,
      compareAndSet: async () => null,
      compareAndDelete: async () => false,
    };
    await expect(new KeyedClaim(store, () => clock.now()).claim("k", "a", TTL)).rejects.toThrow(
      /refused to create "k"/,
    );
  });

  it("settles and releases a claim whose own renewal lands in between", async () => {
    const clock = new ManualClock(START);
    const store = interrupted(await storeOn(clock));
    const claims = new KeyedClaim(store, () => clock.now());

    const settling = (await claims.claim("settled", "a", TTL)).token!;
    store.next = () => claims.renew("settled", settling, TTL);
    expect(await claims.settle("settled", settling, "a", 7, TTL)).toEqual({ state: "settled", value: 7 });
    expect(await claims.read("settled")).toEqual({ state: "settled", value: 7 });

    const releasing = (await claims.claim("released", "a", TTL)).token!;
    store.next = () => claims.renew("released", releasing, TTL);
    expect(await claims.release("released", releasing)).toBe(true);
    expect(await claims.read("released")).toEqual({ state: "new" });
  });

  it("leaves a successor's claim alone when both callers gave the same holder", async () => {
    const clock = new ManualClock(START);
    const store = await storeOn(clock);
    const lapsed = new KeyedClaim(store, () => clock.now());
    const { token } = await lapsed.claim("k", "nightly", TTL);

    clock.advance(TTL);
    const successor = new KeyedClaim(store, () => clock.now());
    expect((await successor.claim("k", "nightly", TTL)).state).toBe("new");

    expect(await lapsed.renew("k", token!, TTL)).toBeNull();
    expect(await lapsed.settle("k", token!, "nightly", 7, TTL)).toBeNull();
    expect(await lapsed.release("k", token!)).toBe(false);
    expect(await successor.read("k")).toEqual({ state: "held", holder: "nightly" });
  });

  it("forgets a claim it could not free once that claim would have lapsed", async () => {
    // The store's clock stands still, so its record outlives the claim: what is
    // left to see is whether this instance still knows that claim is dead.
    const store = interrupted(await storeOn(new ManualClock(START)));
    const clock = new ManualClock(START);
    const claims = new KeyedClaim(store, () => clock.now());
    const abandon = async (key: string) => {
      const { token } = await claims.claim(key, "a", TTL);
      store.next = () => Promise.reject(new Error("the store is down"));
      await expect(claims.release(key, token!)).rejects.toThrow("the store is down");
    };

    await abandon("remembered");
    clock.advance(TTL - 1);
    expect((await claims.claim("remembered", "b", TTL)).state).toBe("new");

    await abandon("forgotten");
    clock.advance(TTL);
    expect(await claims.claim("forgotten", "b", TTL)).toEqual({ state: "held", holder: "a" });
  });
});
