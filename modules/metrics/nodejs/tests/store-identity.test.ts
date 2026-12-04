import { describe, expect, it } from "vitest";
import { pointKey, seriesDigest } from "../src/index.js";

describe("series identity", () => {
  const scope = { name: "Metrics", version: "0.1.0" };
  const target = { job: "shop/api", instance: "a" };

  it("does not depend on attribute order or on the case of the name", () => {
    expect(seriesDigest("Shop.Orders", scope, target, { a: 1, b: "x" })).toBe(seriesDigest("shop.orders", scope, target, { b: "x", a: 1 }));
  });

  it("separates series by name, scope and attributes", () => {
    const base = seriesDigest("shop.orders", scope, target, { a: 1 });
    expect(seriesDigest("shop.other", scope, target, { a: 1 })).not.toBe(base);
    expect(seriesDigest("shop.orders", { name: "Metrics", version: "0.2.0" }, target, { a: 1 })).not.toBe(base);
    expect(seriesDigest("shop.orders", scope, target, { a: 2 })).not.toBe(base);
    expect(seriesDigest("shop.orders", scope, target, { a: "1" })).not.toBe(base);
  });

  it("separates two replicas of one service by their instance, and two services by their job", () => {
    const base = seriesDigest("shop.orders", scope, target, { a: 1 });
    expect(seriesDigest("shop.orders", scope, { ...target, instance: "b" }, { a: 1 })).not.toBe(base);
    expect(seriesDigest("shop.orders", scope, { ...target, job: "api" }, { a: 1 })).not.toBe(base);
    expect(seriesDigest("shop.orders", scope, { job: "", instance: "" }, { a: 1 })).not.toBe(base);
  });

  it("identifies a point by its series and instant", () => {
    const digest = seriesDigest("shop.orders", scope, target, {});
    expect(pointKey(digest, 5n)).toBe(pointKey(digest, 5n));
    expect(pointKey(digest, 5n)).not.toBe(pointKey(digest, 6n));
  });
});
