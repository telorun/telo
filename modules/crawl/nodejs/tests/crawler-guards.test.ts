import { describe, expect, it } from "vitest";
import { sameShape } from "../src/crawler-controller.js";
import { claimFrontier } from "../src/frontier-claims.js";
import { claimRegistryName } from "../src/site-registry.js";
import { productToken } from "../src/user-agent.js";

// telo check refuses a manifest reaching each of these guards before a run
// creates anything, and a reference slot cannot be computed past the check, so
// the guards' own decisions are held here directly.

describe("the crawler's runtime guards", () => {
  it("compares a frontier's message type with Crawl.FrontierEntry by shape", () => {
    const entry = { type: "object", required: ["url"], properties: { url: { type: "string" } } };
    expect(sameShape(entry, structuredClone(entry))).toBe(true);
    expect(sameShape({ type: "object" }, entry)).toBe(false);
  });

  it("refuses a second crawler on one frontier of one kernel until the first lets it go", () => {
    const frontier = {};
    const first = Symbol("first");
    const second = Symbol("second");
    const release = claimFrontier("kernel-1", frontier, first)!;
    expect(claimFrontier("kernel-1", frontier, second)).toBeUndefined();
    expect(claimFrontier("kernel-2", frontier, second)).toBeDefined();
    release();
    expect(claimFrontier("kernel-1", frontier, second)).toBeDefined();
  });

  it("refuses a second crawler name on one site store until the first lets it go", () => {
    const store = {};
    const release = claimRegistryName(store, "shops", Symbol("a"), "Crawl.Crawler \"a\"");
    expect(() => claimRegistryName(store, "shops", Symbol("b"), "Crawl.Crawler \"b\"")).toThrow(
      expect.objectContaining({ code: "ERR_CRAWL_NAME_DUPLICATE" }),
    );
    expect(() => claimRegistryName({}, "shops", Symbol("c"), "Crawl.Crawler \"c\"")).not.toThrow();
    release();
    expect(() => claimRegistryName(store, "shops", Symbol("b"), "Crawl.Crawler \"b\"")).not.toThrow();
  });

  it("reads the robots.txt product token of a user agent", () => {
    expect(productToken("AcmeBot/1.0 (+https://acme.example/bot)")).toBe("AcmeBot");
    expect(productToken("Acme.Bot/1.0")).toBeUndefined();
  });
});
