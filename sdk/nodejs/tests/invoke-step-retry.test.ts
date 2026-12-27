import { describe, expect, it } from "vitest";
import {
  celDurationFromNanos,
  createCancellationSource,
  ERR_FUNCTION_FAILED,
  ERR_INPUT_INVALID,
  ERR_INVOKE_CANCELLED,
  executeInvokeStep,
  InvokeError,
  ManualClock,
  markUnretryable,
  NOOP_LOGGER,
  UNCANCELLABLE_CONTEXT,
  type InvokeContext,
  type InvokeStep,
  type InvokeStepContext,
  type InvokeStepState,
  type Logger,
} from "../src/index.js";

/** The leaf needs nothing else from the kernel, which is what lets a step be
 *  driven here with no kernel at all. `expandValue` is identity: these tests are
 *  about the retry loop, not about CEL. */
function fakeContext(clock: ManualClock): InvokeStepContext {
  return {
    clock,
    log: NOOP_LOGGER,
    expandValue: (value: unknown) => value,
    invoke: async () => {
      throw new Error("unused: the step under test carries a live instance");
    },
    invokeResolved: async () => {
      throw new Error("unused: the step under test carries a live instance");
    },
  };
}

/** A step whose target is an anonymous live instance — the branch that calls the
 *  instance directly, so `calls` counts attempts exactly. */
function stepCalling(
  behaviour: (attempt: number) => unknown,
  retry?: InvokeStep["retry"],
): { step: InvokeStep; calls: () => number } {
  let calls = 0;
  const step: InvokeStep = {
    name: "Target",
    invoke: {
      invoke: async () => {
        calls += 1;
        const outcome = behaviour(calls);
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    } as unknown as InvokeStep["invoke"],
    ...(retry ? { retry } : {}),
  };
  return { step, calls: () => calls };
}

function state(extra?: Partial<InvokeStepState>): InvokeStepState {
  return { steps: {}, ...extra };
}

/** One turn of the event loop: lets the step reach its next wait. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Settles `running`, moving `clock` forward `ms` after each turn so every wait it arms passes. */
async function drive<T>(running: Promise<T>, clock: ManualClock, ms: number): Promise<T> {
  let settled = false;
  running.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (;;) {
    await turn();
    if (settled) return running;
    clock.advance(ms);
  }
}

describe("step retry", () => {
  it("re-attempts a domain failure up to the budget and no further", async () => {
    const { step, calls } = stepCalling(
      (attempt) => (attempt < 3 ? new Error(`attempt ${attempt}`) : { ok: attempt }),
      { attempts: 3, initialDelay: 1, jitter: "none" },
    );
    const s = state();
    const clock = new ManualClock(0);
    await drive(executeInvokeStep(step, fakeContext(clock), s), clock, 1);

    expect(calls()).toBe(3);
    expect(s.steps.Target).toEqual({ result: { ok: 3 } });
  });

  it("honours `attempts` and `factor` evaluated to CEL integers (bigint)", async () => {
    const { step, calls } = stepCalling(
      (attempt) => (attempt < 3 ? new Error(`attempt ${attempt}`) : { ok: attempt }),
      { attempts: 3n, factor: 2n, initialDelay: 1, jitter: "none" },
    );
    const clock = new ManualClock(0);
    await drive(executeInvokeStep(step, fakeContext(clock), state()), clock, 1);

    expect(calls()).toBe(3);
  });

  it("re-dispatches the inputs it already expanded, so an instant read there is one on every attempt", async () => {
    // Each expansion reads the clock afresh; a re-attempt must not expand the inputs again.
    let expansions = 0;
    const clock = new ManualClock(0);
    const ctx: InvokeStepContext = {
      ...fakeContext(clock),
      expandValue: (value: unknown) =>
        value !== null && typeof value === "object" && "issuedAt" in value ? { issuedAt: ++expansions } : value,
    };
    const seen: unknown[] = [];
    const step: InvokeStep = {
      name: "Target",
      invoke: {
        invoke: async (inputs: unknown) => {
          seen.push(inputs);
          if (seen.length < 3) throw new Error(`attempt ${seen.length}`);
          return { ok: true };
        },
      } as unknown as InvokeStep["invoke"],
      inputs: { issuedAt: "clock.now" },
      retry: { attempts: 3, initialDelay: 1, jitter: "none" },
    };
    await drive(executeInvokeStep(step, ctx, state()), clock, 1);

    expect(expansions).toBe(1);
    expect(seen).toEqual([{ issuedAt: 1 }, { issuedAt: 1 }, { issuedAt: 1 }]);
  });

  it("propagates the failure once the budget is exhausted", async () => {
    const { step, calls } = stepCalling(() => new Error("always"), {
      attempts: 2,
      initialDelay: 1,
      jitter: "none",
    });

    const clock = new ManualClock(0);
    await expect(drive(executeInvokeStep(step, fakeContext(clock), state()), clock, 1)).rejects.toThrow("always");
    // attempts counts RE-attempts, so the budget is attempts + 1 calls.
    expect(calls()).toBe(3);
  });

  it("does not re-attempt a contract violation", async () => {
    // A property of the manifest rather than of the work: every re-attempt would
    // fail identically, so the budget is spent between a typo and its diagnostic.
    const { step, calls } = stepCalling(
      () => new InvokeError(ERR_INPUT_INVALID, "inputs do not satisfy inputType"),
      { attempts: 5, initialDelay: 1, jitter: "none" },
    );

    await expect(executeInvokeStep(step, fakeContext(new ManualClock(0)), state())).rejects.toThrow(
      "inputs do not satisfy inputType",
    );
    expect(calls()).toBe(1);
  });

  it("does not re-attempt a failed module function", async () => {
    // A synchronous call with the same arguments fails the same way again.
    const { step, calls } = stepCalling(
      () => new InvokeError(ERR_FUNCTION_FAILED, "Function 'Self.divide' failed: division by zero"),
      { attempts: 5, initialDelay: 1, jitter: "none" },
    );

    await expect(executeInvokeStep(step, fakeContext(new ManualClock(0)), state())).rejects.toThrow(
      "Function 'Self.divide' failed",
    );
    expect(calls()).toBe(1);
  });

  it("does not re-attempt a failure marked as one no call changes, nor wait", async () => {
    const refused = new InvokeError("ERR_REFUSED", "never read");
    markUnretryable(refused);
    const { step, calls } = stepCalling(() => refused, { attempts: 3, initialDelay: 3_600_000, jitter: "none" });
    // Nothing moves this clock, so a wait would never end.
    await expect(executeInvokeStep(step, fakeContext(new ManualClock(0)), state())).rejects.toBe(refused);
    expect(calls()).toBe(1);
  });

  it("does not re-attempt a cancelled dispatch", async () => {
    const { step, calls } = stepCalling(
      () => new InvokeError(ERR_INVOKE_CANCELLED, "Invoke cancelled"),
      { attempts: 5, initialDelay: 1, jitter: "none" },
    );

    await expect(executeInvokeStep(step, fakeContext(new ManualClock(0)), state())).rejects.toThrow(
      "Invoke cancelled",
    );
    expect(calls()).toBe(1);
  });

  it("abandons the backoff when the invocation is cancelled", async () => {
    // The wait is the one interval a cancelled run would otherwise sit out: every
    // step boundary is already a cancellation point, because the kernel refuses a
    // dispatch reached after the tree was cancelled, but a backoff is time spent
    // inside the leaf where that gate cannot see it.
    const clock = new ManualClock(0);
    const source = createCancellationSource(clock);
    const { step, calls } = stepCalling(() => new Error("always"), {
      attempts: 5,
      initialDelay: 30_000,
      jitter: "none",
    });

    const running = executeInvokeStep(step, fakeContext(clock), state({ invokeCtx: source.context }));
    while (calls() < 1) await turn();
    source.cancelAfter(20);

    await expect(drive(running, clock, 20)).rejects.toMatchObject({ code: ERR_INVOKE_CANCELLED });
    // Far below the 30s backoff it was parked in, and with no second attempt.
    expect(clock.monotonicNow()).toBeLessThan(30_000);
    expect(calls()).toBe(1);
  });

  it("carries the failure that caused the wait into the cancellation", async () => {
    // Otherwise cancelling mid-backoff reports only that the run stopped, and the
    // error being retried — the thing the author cares about — is gone.
    const clock = new ManualClock(0);
    const source = createCancellationSource(clock);
    const { step, calls } = stepCalling(() => new InvokeError("ERR_UPSTREAM", "upstream said 503"), {
      attempts: 5,
      initialDelay: 30_000,
      jitter: "none",
    });

    const running = executeInvokeStep(step, fakeContext(clock), state({ invokeCtx: source.context }));
    while (calls() < 1) await turn();
    source.cancelAfter(20);

    await expect(drive(running, clock, 20)).rejects.toMatchObject({
      code: ERR_INVOKE_CANCELLED,
      data: {
        step: "Target",
        pendingFailure: { code: "ERR_UPSTREAM", message: "upstream said 503" },
      },
    });
  });

  it("waits out the backoff on the step context's clock", async () => {
    const clock = new ManualClock(0);
    const { step, calls } = stepCalling(
      (attempt) => (attempt < 2 ? new Error("first") : { ok: true }),
      { attempts: 1, initialDelay: 30_000, jitter: "none" },
    );
    const s = state();
    await drive(executeInvokeStep(step, fakeContext(clock), s), clock, 30_000);
    expect(calls()).toBe(2);
    expect(s.steps.Target).toEqual({ result: { ok: true } });
  });

  it("waits out the backoff when no invocation context was forwarded", async () => {
    // A caller that assembled a step in code has no invocation to forward, so an
    // absent context must degrade to an ordinary wait rather than a broken loop.
    const { step, calls } = stepCalling(
      (attempt) => (attempt < 2 ? new Error("first") : { ok: true }),
      { attempts: 1, initialDelay: 5, jitter: "none" },
    );

    const clock = new ManualClock(0);
    await drive(executeInvokeStep(step, fakeContext(clock), state()), clock, 5);
    expect(calls()).toBe(2);
  });

  it("rejects a malformed legacy `delay` rather than silently defaulting", async () => {
    const { step } = stepCalling(() => new Error("always"), {
      attempts: 1,
      delay: "1x",
      jitter: "none",
    });

    await expect(executeInvokeStep(step, fakeContext(new ManualClock(0)), state())).rejects.toThrow(
      /invalid 'delay'/,
    );
  });

  it("reads the legacy `delay` as the initial wait when `initialDelay` is absent", async () => {
    const { step, calls } = stepCalling(
      (attempt) => (attempt < 2 ? new Error("first") : { ok: true }),
      { attempts: 1, delay: "5ms", jitter: "none" },
    );

    const clock = new ManualClock(0);
    await drive(executeInvokeStep(step, fakeContext(clock), state()), clock, 5);
    expect(calls()).toBe(2);
  });
});

describe("step retry — durations and the failure's own wait", () => {
  const ms = (n: number) => celDurationFromNanos(BigInt(n) * 1_000_000n);

  it("reads its delays as durations", async () => {
    const { step, calls } = stepCalling(
      (attempt) => (attempt < 3 ? new Error("again") : { ok: true }),
      { attempts: 2, initialDelay: ms(5), maxDelay: ms(10), jitter: "none" },
    );
    const clock = new ManualClock(0);
    await drive(executeInvokeStep(step, fakeContext(clock), state()), clock, 5);
    expect(calls()).toBe(3);
  });

  it("waits what `retryAfter` yields instead of the computed backoff", async () => {
    // The backoff would park the step for a minute; the failure says 5ms. The
    // expression sees the failure as `error`, so it reads the failure's own data.
    let seen: unknown;
    const clock = new ManualClock(0);
    const ctx: InvokeStepContext = {
      ...fakeContext(clock),
      expandValue: (value, scope) => {
        if (value !== "retryAfter") return value;
        seen = scope.error;
        return ms((scope.error as { data: { waitMs: number } }).data.waitMs);
      },
    };
    const { step, calls } = stepCalling(
      (attempt) =>
        attempt < 2 ? new InvokeError("ERR_RATE_LIMITED", "slow down", { waitMs: 5 }) : { ok: true },
      { attempts: 1, initialDelay: ms(60_000), maxDelay: ms(60_000), retryAfter: "retryAfter" },
    );
    await drive(executeInvokeStep(step, ctx, state()), clock, 5);
    expect(calls()).toBe(2);
    expect(clock.monotonicNow()).toBeLessThan(60_000);
    expect(seen).toEqual({ code: "ERR_RATE_LIMITED", message: "slow down", data: { waitMs: 5 } });
  });

  it("keeps the computed backoff when `retryAfter` yields null", async () => {
    const clock = new ManualClock(0);
    const ctx: InvokeStepContext = {
      ...fakeContext(clock),
      expandValue: (value) => (value === "retryAfter" ? null : value),
    };
    const { step, calls } = stepCalling(
      (attempt) => (attempt < 2 ? new Error("first") : { ok: true }),
      { attempts: 1, initialDelay: ms(5), retryAfter: "retryAfter" },
    );
    await drive(executeInvokeStep(step, ctx, state()), clock, 5);
    expect(calls()).toBe(2);
  });

  it("refuses a `retryAfter` result that is not a duration", async () => {
    const ctx: InvokeStepContext = {
      ...fakeContext(new ManualClock(0)),
      expandValue: (value) => (value === "retryAfter" ? 5 : value),
    };
    const { step } = stepCalling(() => new Error("always"), {
      attempts: 1,
      initialDelay: ms(5),
      retryAfter: "retryAfter",
    });
    await expect(executeInvokeStep(step, ctx, state())).rejects.toMatchObject({
      code: "ERR_INVALID_VALUE",
      data: { field: "retryAfter", pendingFailure: { message: "always" } },
    });
  });
});

describe("step retry — unretryable kernel verdicts", () => {
  it.each([
    ["ERR_RESOURCE_NOT_FOUND", "no resource named 'Typo'"],
    ["ERR_RESOURCE_NOT_INVOKABLE", "'Server' is not invocable"],
    ["ERR_REF_UNRESOLVED", "'invoke' must be a `!ref`"],
  ])("does not re-attempt %s", async (code, message) => {
    // A misspelled target does not become spelled correctly after eight seconds
    // of backoff — the same reasoning that excludes a contract violation.
    const { step, calls } = stepCalling(() => new InvokeError(code, message), {
      attempts: 5,
      initialDelay: 1,
      jitter: "none",
    });

    await expect(executeInvokeStep(step, fakeContext(new ManualClock(0)), state())).rejects.toThrow(message);
    expect(calls()).toBe(1);
  });
});

describe("a retry of a call that may take effect", () => {
  interface Written {
    message: string;
    attributes: unknown;
    eventName?: string;
  }

  /** A step whose target is recorded as a runtime records a marked call: `answer` is
   *  its outcome, an `ERR_NOT_SENT` proving that nothing took effect. */
  function recordedStep(answer: (attempt: number) => unknown, step: Partial<InvokeStep>): { step: InvokeStep; calls: () => number } {
    const target = stepCalling(answer);
    const { invoke } = target.step.invoke as unknown as { invoke: () => Promise<unknown> };
    const recorded = async (_inputs: unknown, ctx: InvokeContext) => {
      const settle = ctx.attempt!.enter({ kind: "Acme.Send", name: "send" });
      try {
        const result = await invoke();
        settle(false);
        return result;
      } catch (err) {
        const { code } = err as { code?: string };
        settle(code === "ERR_NOT_SENT", code);
        throw err;
      }
    };
    return { step: { ...target.step, ...step, invoke: { invoke: recorded } as unknown as InvokeStep["invoke"] }, calls: target.calls };
  }

  const NOT_SENT = new InvokeError("ERR_NOT_SENT", "refused");
  const UNKNOWN = new InvokeError("ERR_UNKNOWN", "the answer was lost");
  const RETRY = { attempts: 3, initialDelay: 1, jitter: "none" } as const;

  /** Runs `step`, moving its clock past every wait: what it failed with, and what it logged. */
  async function run(step: InvokeStep, clock = new ManualClock(0)): Promise<{ failure: unknown; written: Written[] }> {
    const written: Written[] = [];
    const log: Logger = {
      ...NOOP_LOGGER,
      warn: (message, attributes, options) => void written.push({ message, attributes, eventName: options?.eventName }),
    };
    const failure = await drive(executeInvokeStep(step, { ...fakeContext(clock), log }, state()), clock, 10).then(
      () => undefined,
      (err: unknown) => err,
    );
    return { failure, written };
  }

  it("re-attempts after a proven failure alone, within the budget", async () => {
    const always = recordedStep(() => NOT_SENT, { retry: RETRY });
    expect(await run(always.step)).toEqual({ failure: NOT_SENT, written: [] });
    expect(always.calls()).toBe(4);
  });

  it("withholds any other, throwing it unchanged and saying which call it was", async () => {
    const { step, calls } = recordedStep((attempt) => (attempt === 1 ? NOT_SENT : UNKNOWN), { retry: RETRY });
    const { failure, written } = await run(step);
    expect(failure).toBe(UNKNOWN);
    expect(calls()).toBe(2);
    expect(written).toEqual([
      {
        message:
          "Step 'Target' failed with ERR_UNKNOWN and is not repeated (2 re-attempts left): " +
          "Acme.Send 'send' failed with ERR_UNKNOWN, which does not say that repeating it is safe.",
        attributes: {
          "error.type": "ERR_UNKNOWN",
          "telo.resource.kind": "Acme.Send",
          "telo.resource.name": "send",
          "telo.retry.attempt": 2,
          "telo.retry.attempts": 3,
        },
        eventName: "telo.retry.withheld",
      },
    ]);
  });

  it("says nothing where the policy or the budget ended the loop already", async () => {
    const excluded = recordedStep(() => UNKNOWN, { retry: { ...RETRY, nonRetryable: ["ERR_UNKNOWN"] } });
    const spent = recordedStep((attempt) => (attempt === 1 ? NOT_SENT : UNKNOWN), { retry: { ...RETRY, attempts: 1 } });
    for (const { step } of [excluded, spent]) {
      expect(await run(step)).toEqual({ failure: UNKNOWN, written: [] });
    }
  });

  it("withholds an answer that came past the step's timeout, and repeats a proven failure under one", async () => {
    const clock = new ManualClock(0);
    const late = recordedStep(
      () => {
        clock.advance(20);
        return "sent";
      },
      { retry: RETRY, timeout: 5 },
    );
    const { failure, written } = await run(late.step, clock);
    expect(failure).toMatchObject({ code: "ERR_STEP_TIMEOUT" });
    expect(late.calls()).toBe(1);
    expect(written.map((each) => each.eventName)).toEqual(["telo.retry.withheld"]);

    const proven = recordedStep((attempt) => (attempt === 1 ? NOT_SENT : "sent"), { retry: RETRY, timeout: 5_000 });
    expect(await run(proven.step)).toEqual({ failure: undefined, written: [] });
    expect(proven.calls()).toBe(2);
  });

  it("journals a due time only for an attempt it will repeat", async () => {
    const decided: string[] = [];
    const durable = {
      step: (_path: string, _target: unknown, _inputs: unknown, execute: () => Promise<unknown>) => execute(),
      decide: async (path: string, _kind: string, compute: () => unknown) => {
        decided.push(path);
        return path.includes("retry") ? 0 : compute();
      },
      writesInside: () => false,
    } as unknown as InvokeContext["durable"];
    const { step } = recordedStep((attempt) => (attempt === 1 ? NOT_SENT : UNKNOWN), {
      retry: { ...RETRY, initialDelay: 3_600_000, maxDelay: 3_600_000 },
    });
    const invokeCtx: InvokeContext = { ...UNCANCELLABLE_CONTEXT, durable };
    await expect(executeInvokeStep(step, fakeContext(new ManualClock(0)), state({ invokeCtx }))).rejects.toBe(UNKNOWN);
    expect(decided).toEqual(["Target/inputs", "Target/retry[0]"]);
  });
});

describe("step timeout", () => {
  /** A target that answers only when cancelled, after telling the test it was called. */
  function waitingTarget(): { step: InvokeStep; called: Promise<void> } {
    let called!: () => void;
    const step: InvokeStep = {
      name: "Target",
      invoke: {
        invoke: (_inputs: unknown, ctx: InvokeContext) =>
          new Promise((_resolve, reject) => {
            ctx.cancellation.onCancelled((reason) => reject(new InvokeError(ERR_INVOKE_CANCELLED, String(reason))));
            called();
          }),
      } as unknown as InvokeStep["invoke"],
    };
    return { step, called: new Promise<void>((resolve) => (called = resolve)) };
  }

  it("fails the step with ERR_STEP_TIMEOUT once its clock passes the bound, cancelling the target", async () => {
    const clock = new ManualClock(0);
    const { step, called } = waitingTarget();
    const running = executeInvokeStep({ ...step, timeout: 5_000 }, fakeContext(clock), state());
    await called;
    clock.advance(5_000);
    await expect(running).rejects.toMatchObject({ code: "ERR_STEP_TIMEOUT", data: { step: "Target", timeout: 5_000 } });
  });

  it("is a timeout when the answer arrives once the bound has passed", async () => {
    const clock = new ManualClock(0);
    const { step } = stepCalling(() => {
      clock.advance(20);
      return "late";
    });
    await expect(
      executeInvokeStep({ ...step, timeout: 5 }, fakeContext(clock), state()),
    ).rejects.toMatchObject({ code: "ERR_STEP_TIMEOUT", data: { step: "Target", timeout: 5 } });
  });

  it("returns an answer that arrives within the deadline", async () => {
    const clock = new ManualClock(0);
    const { step } = stepCalling(() => "on time");
    const s = state();
    await executeInvokeStep({ ...step, timeout: 1000 }, fakeContext(clock), s);
    expect(s.steps.Target).toEqual({ result: "on time" });
  });
});
