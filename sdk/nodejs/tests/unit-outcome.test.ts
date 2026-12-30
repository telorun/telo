import { describe, expect, it } from "vitest";
import {
  createCancellationSource,
  DurableSuspension,
  ERR_INVOKE_CANCELLED,
  InvokeError,
  ManualClock,
  outcomeOf,
} from "../src/index.js";

describe("outcomeOf", () => {
  it.each([
    ["a cancellation", new InvokeError(ERR_INVOKE_CANCELLED, "client-disconnect"), "cancelled"],
    ["a durable suspension", new DurableSuspension("run-1", "approve", "orders", { token: "approved" }), "parked"],
    ["a structured coded error", new InvokeError("ERR_ORDER_REJECTED", "no stock"), "rejected"],
    ["any other error, a system's code included", Object.assign(new Error("reset"), { code: "ECONNRESET" }), "failed"],
  ] as const)("reads %s", (_label, thrown, outcome) => {
    expect(outcomeOf(thrown)).toBe(outcome);
  });
});

describe("a cancellation token's signal", () => {
  it("aborts with the cancellation error, so what a fetch rejects with is read as one", async () => {
    const source = createCancellationSource(new ManualClock(0));
    source.cancel("client-disconnect");
    const thrown = await fetch("http://127.0.0.1:9/", { signal: source.context.cancellation.signal }).catch(
      (error: unknown) => error,
    );
    expect(thrown).toMatchObject({ code: ERR_INVOKE_CANCELLED, message: "client-disconnect" });
    expect(outcomeOf(thrown)).toBe("cancelled");
  });
});
