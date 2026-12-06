import { describe, expect, it } from "vitest";
import type { ResourceContext } from "@telorun/sdk";
import { create } from "../src/visit-controller.js";

// telo check refuses each of these before a run reaches creation, so the
// controller's twins are held here directly.

const frontierEntry = { type: "object", required: ["url"], properties: { url: { type: "string" } } };

function frontier(messageType: unknown): Record<string, unknown> {
  const store: Record<string, unknown> = { settings: () => ({ messageType, maxMessageBytes: 1024 }) };
  for (const method of ["enqueue", "claim", "renew", "complete", "release", "kill", "stats", "get", "list", "cancel", "requeue"]) {
    store[method] = () => undefined;
  }
  return store;
}

function context(kernel = "kernel-1"): ResourceContext {
  return {
    kernelInstanceId: kernel,
    lookupSchema: (name: string) => (name === "FrontierEntry" ? frontierEntry : undefined),
    resolveRef: (value: unknown, guard: (value: unknown) => boolean) => {
      if (!guard(value)) throw new Error("the reference holds no such instance");
      return value;
    },
    effect: (_reason: string, body: () => Promise<{ inverse?: () => void }>) => body(),
  } as unknown as ResourceContext;
}

const resource = (overrides: Record<string, unknown>) =>
  ({
    metadata: { name: "visit" },
    userAgent: "AcmeBot/1.0",
    seeds: { urls: ["https://acme.example/"] },
    timeout: 10_000,
    ...overrides,
  }) as never;

async function initialize(visit: unknown): Promise<{ inverse?: () => void }> {
  return (visit as { init(): Promise<{ inverse?: () => void }> }).init();
}

describe("Crawl.Visit creation", () => {
  it("refuses a user agent whose first product name is not a robots.txt token", async () => {
    await expect(create(resource({ userAgent: "Acme.Bot/1.0" }), context())).rejects.toMatchObject({
      code: "ERR_CRAWL_USER_AGENT_TOKEN_INVALID",
    });
  });

  it("refuses seeds naming no URL or sitemap", async () => {
    await expect(create(resource({ seeds: { sitemapsFromRobots: true } }), context())).rejects.toMatchObject({
      code: "ERR_CRAWL_SEEDS_EMPTY",
    });
  });

  it("refuses a frontier whose message type is not Crawl.FrontierEntry", async () => {
    const visit = await create(resource({ frontier: frontier({ type: "object" }) }), context());
    await expect(initialize(visit)).rejects.toMatchObject({ code: "ERR_CRAWL_FRONTIER_MESSAGE_TYPE_MISMATCH" });
  });

  it("refuses a second crawler on one frontier until the first lets it go", async () => {
    const shared = frontier(frontierEntry);
    const first = await initialize(await create(resource({ frontier: shared }), context()));
    const second = await create(resource({ frontier: shared }), context());
    await expect(initialize(second)).rejects.toMatchObject({ code: "ERR_CRAWL_FRONTIER_SHARED" });
    first.inverse?.();
    await expect(initialize(second)).resolves.toBeDefined();
  });
});
