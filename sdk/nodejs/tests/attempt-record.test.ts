import { describe, expect, it } from "vitest";
import { openAttempt, UNCANCELLABLE_CONTEXT, type OpenAttempt } from "../src/index.js";

const enter = (attempt: OpenAttempt, name: string) => attempt.context.attempt!.enter({ kind: "Acme.Send", name });

describe("an attempt record", () => {
  it("is blocked by a call from the moment it begins, unless it proves that nothing took effect", () => {
    const attempt = openAttempt();
    expect(attempt.repeatable).toBe(true);
    const settle = enter(attempt, "a");
    // One still running when the attempt ends counts.
    expect(attempt.repeatable).toBe(false);
    settle(true, "ERR_NOT_SENT");
    expect(attempt.repeatable).toBe(true);
    enter(attempt, "a")(false, "ERR_UNKNOWN");
    expect(attempt).toMatchObject({ repeatable: false, blockedBy: { kind: "Acme.Send", name: "a", code: "ERR_UNKNOWN" } });
  });

  it("is blocked by any one of the calls made at once, naming the first that was", () => {
    const attempt = openAttempt();
    const [a, b, c] = ["a", "b", "c"].map((name) => enter(attempt, name));
    c!(false);
    a!(true);
    b!(false);
    expect(attempt).toMatchObject({ repeatable: false, blockedBy: { name: "b" } });
  });

  it("holds a call settled once, whatever is said after", () => {
    const attempt = openAttempt();
    const settle = enter(attempt, "a");
    settle(false);
    settle(true);
    expect(attempt.repeatable).toBe(false);
  });

  it("blocks every attempt it runs inside, and is blocked by none of them", () => {
    const outer = openAttempt();
    const first = openAttempt(outer.context);
    enter(first, "a")(true);
    const second = openAttempt(outer.context);
    enter(second, "a")(false);
    expect([outer, first, second].map((attempt) => attempt.repeatable)).toEqual([false, true, false]);
    expect(openAttempt(outer.context).repeatable).toBe(true);
  });

  it("keeps nothing of what ran inside a guard that completed, there and in every attempt around it", () => {
    const outer = openAttempt();
    const inner = openAttempt(outer.context);
    const guard = inner.context.attempt!.guard();
    const calls = ["completed", "failed", "running"].map((name) => guard.record.enter({ kind: "Acme.Send", name }));
    calls[0]!(false);
    calls[1]!(false, "ERR_UNKNOWN");
    expect([outer.repeatable, inner.repeatable]).toEqual([false, false]);
    guard.clear();
    expect([outer.repeatable, inner.repeatable]).toEqual([true, true]);
    // A call its body left running ends late, and one it left behind begins late.
    calls[2]!(false, "ERR_UNKNOWN");
    guard.record.enter({ kind: "Acme.Send", name: "late" });
    expect([outer.repeatable, inner.repeatable]).toEqual([true, true]);
  });

  it("keeps what a guard inside one that failed did not clear, and what ran beside a guard", () => {
    const attempt = openAttempt();
    const around = attempt.context.attempt!.guard();
    const within = around.record.guard();
    within.record.enter({ kind: "Acme.Send", name: "a" })(false);
    around.record.enter({ kind: "Acme.Send", name: "b" })(false, "ERR_UNKNOWN");
    within.clear();
    expect(attempt).toMatchObject({ repeatable: false, blockedBy: { name: "b", code: "ERR_UNKNOWN" } });
    enter(attempt, "c")(false);
    around.clear();
    expect(attempt).toMatchObject({ repeatable: false, blockedBy: { name: "c" } });
  });

  it("carries what its base does but the place of the base's own call", () => {
    const base = { ...UNCANCELLABLE_CONTEXT, traceId: "t", inputsAt: "/steps/0/inputs" };
    const { context } = openAttempt(base);
    expect(context).toMatchObject({ cancellation: UNCANCELLABLE_CONTEXT.cancellation, traceId: "t" });
    expect(context.inputsAt).toBeUndefined();
  });
});
