import { retryBackoffMs, type ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { ConsumerDelivery } from "../src/consumer-delivery.js";

describe("ConsumerDelivery retry policy", () => {
  it("reads `attempts` and `factor` evaluated to CEL integers (bigint)", () => {
    // Construction reads only the resource, never the context.
    const delivery = new ConsumerDelivery(
      "Queue.Worker 'w'",
      { metadata: { name: "w" }, timeout: 1000, retry: { attempts: 3n, factor: 3n, initialDelay: 10, jitter: "none" } },
      undefined as unknown as ResourceContext,
    );

    expect(delivery.policy.retry.attempts).toBe(3);
    expect(retryBackoffMs(delivery.policy.retry, 2)).toBe(90);
  });
});
