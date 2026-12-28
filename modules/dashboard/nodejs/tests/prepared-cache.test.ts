import { describe, expect, it } from "vitest";
import { PreparedCache } from "../src/prepared-cache.js";

// Internal: how many are held, and when each is released, shows in no answer of an operation.

/** Values that write down what becomes of them. */
function maker() {
  const made: string[] = [];
  const released: string[] = [];
  const make = (key: string) => async () => {
    made.push(key);
    return { key, release: async () => void released.push(key) };
  };
  return { made, released, make };
}

describe("PreparedCache", () => {
  it("holds the most recently used and releases the rest", async () => {
    const { made, released, make } = maker();
    const cache = new PreparedCache<{ key: string; release(): Promise<void> }>(64);
    for (let index = 0; index < 1000; index++) await (await cache.lease(`d${index}`, make(`d${index}`))).release();
    expect(released).toEqual(Array.from({ length: 936 }, (_, index) => `d${index}`));
    // Those it holds are not made again, and one used again stays the longest.
    await (await cache.lease("d936", make("d936"))).release();
    await (await cache.lease("new", make("new"))).release();
    expect(made).toHaveLength(1001);
    expect(released.at(-1)).toBe("d937");
  });

  it("makes a value once for all who ask at once", async () => {
    const { made, make } = maker();
    const cache = new PreparedCache<{ key: string; release(): Promise<void> }>(64);
    const [first, second] = await Promise.all([cache.lease("a", make("a")), cache.lease("a", make("a"))]);
    expect(first.value).toBe(second.value);
    expect(made).toEqual(["a"]);
  });

  it("releases a value that left once nobody uses it", async () => {
    const { released, make } = maker();
    const cache = new PreparedCache<{ key: string; release(): Promise<void> }>(1);
    const [first, second] = [await cache.lease("a", make("a")), await cache.lease("a", make("a"))];
    await cache.lease("b", make("b"));
    await first.release();
    await first.release();
    expect(released).toEqual([]);
    await second.release();
    expect(released).toEqual(["a"]);
  });

  it("makes again what could not be made", async () => {
    const { make } = maker();
    const cache = new PreparedCache<{ key: string; release(): Promise<void> }>(64);
    const broken = () => Promise.reject(new Error("broken"));
    const asked = await Promise.allSettled([cache.lease("a", broken), cache.lease("a", broken)]);
    expect(asked.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect((await cache.lease("a", make("a"))).value.key).toBe("a");
  });
});
