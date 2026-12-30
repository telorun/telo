import {
  celTimestampFromMillis,
  createCancellationSource,
  durationNanos,
  HOST_CLOCK,
  InvokeError,
  markUnretryable,
  NOOP_LOGGER,
  SEVERITY,
  UNCANCELLABLE_CONTEXT,
  type CelDuration,
  type InvokeContext,
  type Logger,
  type SpanOutcome,
  type UnitSettleDetail,
} from "@telorun/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DecodedMessage } from "../src/queue-operation.js";
import {
  QUEUE_STORE_ABI,
  type ClaimedMessage,
  type QueueError,
  type QueueSettings,
  type QueueStore,
  type ReleaseRequest,
} from "../src/queue-store-contract.js";
import { durationOfMs, SHUTDOWN_CANCEL_GRACE_MS, WorkerLoop, type Delivery, type WorkerHost, type WorkerPolicy } from "../src/worker-loop.js";

const ms = (duration: CelDuration) => Number(durationNanos(duration) / 1_000_000n);
const settled = { status: "settled" } as const;

/** A store that hands out the messages it is given, once each, and records
 *  every settlement. `renewals` answers each renewal in turn. */
class FakeStore implements QueueStore {
  readonly calls: Array<[string, ...unknown[]]> = [];
  claimFailures = 0;
  killFails = false;
  renewals: Array<"held" | "lost" | "cancelled" | "throw" | "hang"> = [];
  /** What every renewal past the scripted ones answers. */
  renewalsAfter: "held" | "throw" | "hang" = "held";

  constructor(private queue: ClaimedMessage[]) {}

  abi() {
    return QUEUE_STORE_ABI;
  }

  settings(): QueueSettings {
    return { messageType: { type: "object" }, maxMessageBytes: 1024 };
  }
  async enqueue() {
    return [];
  }
  async claim(request: { limit: number }) {
    if (this.claimFailures > 0) {
      this.claimFailures--;
      this.calls.push(["claim-failed"]);
      throw new Error("connection refused");
    }
    const messages = this.queue.splice(0, request.limit);
    if (messages.length > 0) this.calls.push(["claim", messages.map((m) => m.id)]);
    return { messages };
  }
  async renew(claim: string) {
    const status = this.renewals.shift() ?? this.renewalsAfter;
    this.calls.push(["renew", claim, status]);
    if (status === "throw") throw new Error("connection refused");
    if (status === "hang") return new Promise<never>(() => undefined);
    return { status };
  }
  async complete(claim: string) {
    this.calls.push(["complete", claim]);
    return settled;
  }
  async release(claim: string, release: ReleaseRequest) {
    this.calls.push(["release", claim, release]);
    return settled;
  }
  async kill(claim: string, error: QueueError) {
    this.calls.push(["kill", claim, error]);
    if (this.killFails) throw new Error("connection refused");
    return settled;
  }
  async stats() {
    return { pending: 0, scheduled: 0, running: 0, dead: 0, oldestPendingAge: null, exact: true };
  }
  /** Work is left while messages are unclaimed or `hasWorkAnswers` says so. */
  hasWorkAnswers: boolean[] = [];
  async hasWork() {
    this.calls.push(["hasWork"]);
    return this.hasWorkAnswers.shift() ?? this.queue.length > 0;
  }
  settlements() {
    return this.calls.filter(([what]) => what === "complete" || what === "release" || what === "kill");
  }
}

function claimed(overrides: Partial<ClaimedMessage> = {}): ClaimedMessage {
  return {
    id: "m1",
    claim: "c1",
    body: "{}",
    generation: 1,
    attempt: 1,
    enqueuedAt: celTimestampFromMillis(0),
    lapsed: false,
    ...overrides,
  };
}

const policy = (overrides: Partial<WorkerPolicy> = {}): WorkerPolicy => ({
  concurrency: 1,
  lease: durationOfMs(60),
  leaseMs: 60,
  timeoutMs: 1_000,
  shutdownGraceMs: 50,
  retry: { attempts: 2, initialDelay: 100, jitter: "none" },
  ...overrides,
});

interface Recorded {
  warnings: string[];
  warningEvents: Array<string | undefined>;
  withheld: unknown[];
  handled: Array<{ delivery: Delivery; message: unknown }>;
  dead: Array<{ message: unknown; error: QueueError }>;
  /** What each delivery's unit was settled with. */
  endings: Array<{ outcome: SpanOutcome; detail: UnitSettleDetail }>;
}

function host(
  store: FakeStore,
  behaviour: {
    handler?: (ctx: InvokeContext) => Promise<unknown>;
    onDead?: ((error: QueueError, ctx: InvokeContext) => Promise<unknown>) | null;
    read?: (message: ClaimedMessage) => DecodedMessage;
    retryAfterMs?: (err: unknown) => number | undefined;
    deferMs?: (delivery: Delivery, message: unknown, result: unknown) => number | undefined;
  } = {},
): { host: WorkerHost; recorded: Recorded } {
  const recorded: Recorded = { warnings: [], warningEvents: [], withheld: [], handled: [], dead: [], endings: [] };
  const log: Logger = { ...NOOP_LOGGER, warn: (message: string, attributes?: unknown, options?: { eventName?: string }) => {
      recorded.warnings.push(message);
      recorded.warningEvents.push(options?.eventName);
      if (options?.eventName === "telo.retry.withheld") recorded.withheld.push(attributes);
    },
  };
  const onDead = behaviour.onDead === undefined ? async () => undefined : behaviour.onDead;
  return {
    recorded,
    host: {
      store,
      log,
      read: behaviour.read ?? (() => ({ ok: true, message: { orderId: "o-1" } })),
      // The loop's timers and its lease run on host time, and so does the handler's deadline.
      clock: HOST_CLOCK,
      createCancellationSource: () => createCancellationSource(HOST_CLOCK),
      rootContext: (cancellation) => cancellation?.context ?? UNCANCELLABLE_CONTEXT,
      openUnit: async () => ({
        context: UNCANCELLABLE_CONTEXT,
        settle: async (outcome, detail) => void recorded.endings.push({ outcome, detail }),
      }),
      runHandler: async (delivery, message, ctx) => {
        recorded.handled.push({ delivery, message });
        return behaviour.handler?.(ctx);
      },
      ...(onDead === null
        ? {}
        : {
            runOnDead: async (delivery: Delivery, message: unknown, error: QueueError, ctx: InvokeContext) => {
              recorded.dead.push({ message, error });
              return onDead(error, ctx);
            },
          }),
      ...(behaviour.deferMs ? { deferMs: behaviour.deferMs } : {}),
      retryAfterMs: behaviour.retryAfterMs ?? (() => undefined),
      random: () => 0.5,
    },
  };
}

/** Runs the loop until the store has settled `count` times, then stops it. */
async function runUntil(loop: WorkerLoop, store: FakeStore, count = 1): Promise<void> {
  loop.start();
  const deadline = Date.now() + 3_000;
  while (store.settlements().length < count) {
    if (Date.now() > deadline) throw new Error(`timed out; calls: ${JSON.stringify(store.calls)}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await loop.stop();
}

/** Each delivery's record, as its unit was settled. */
const records = (recorded: Recorded) =>
  recorded.endings.map(({ outcome, detail }) => [
    outcome,
    detail.completionRecord!.severity,
    detail.completionRecord!.message,
    detail.attributes?.["telo.queue.delivery.disposition"],
  ]);

const never = (ctx: InvokeContext) =>
  new Promise((resolve, reject) => {
    ctx.cancellation.onCancelled((reason) =>
      reject(new InvokeError("ERR_INVOKE_CANCELLED", reason ?? "cancelled")),
    );
  });

let loops: WorkerLoop[] = [];
afterEach(async () => {
  await Promise.all(loops.map((loop) => loop.stop()));
  loops = [];
});
function worker(store: FakeStore, h: WorkerHost, p: WorkerPolicy = policy()): WorkerLoop {
  const loop = new WorkerLoop("Queue.Worker \"test\"", p, h);
  loops.push(loop);
  return loop;
}

describe("Queue.Worker delivery outcomes", () => {
  it("completes a message whose handler returns, handing it the delivery", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h, recorded } = host(store);
    await runUntil(worker(store, h), store);
    expect(store.settlements()).toEqual([["complete", "c1"]]);
    expect(recorded.handled[0]).toMatchObject({
      delivery: { messageId: "m1", attempt: 1 },
      message: { orderId: "o-1" },
    });
  });

  it("releases a retryable failure with attempts left after the backoff, recording the error", async () => {
    const store = new FakeStore([claimed({ attempt: 2 })]);
    const { host: h } = host(store, {
      handler: async () => {
        throw new InvokeError("ERR_UPSTREAM", "upstream down", { status: 503 });
      },
    });
    await runUntil(worker(store, h), store);
    const [[, claim, release]] = store.settlements() as [[string, string, ReleaseRequest]];
    expect(claim).toBe("c1");
    // Attempt 2 failed: the second re-attempt waits initialDelay × factor.
    expect(ms(release.visibleAfter)).toBe(200);
    expect(release).toMatchObject({
      giveBack: false,
      error: { code: "ERR_UPSTREAM", message: "upstream down", data: { status: 503 } },
    });
  });

  it("waits what retryAfter asks instead of the backoff", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h } = host(store, {
      handler: async () => {
        throw new InvokeError("ERR_RATE_LIMITED", "slow down");
      },
      retryAfterMs: () => 7_000,
    });
    await runUntil(worker(store, h), store);
    const [[, , release]] = store.settlements() as [[string, string, ReleaseRequest]];
    expect(ms(release.visibleAfter)).toBe(7_000);
  });

  it("dead-letters a non-retryable code after onDead ran, writing one record", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h, recorded } = host(store, {
      handler: async () => {
        throw new InvokeError("ERR_PAYMENT_DECLINED", "declined");
      },
    });
    await runUntil(worker(store, h, policy({ retry: { attempts: 5, nonRetryable: ["ERR_PAYMENT_DECLINED"] } })), store);
    expect(recorded.dead).toEqual([
      { message: { orderId: "o-1" }, error: { code: "ERR_PAYMENT_DECLINED", message: "declined" } },
    ]);
    expect(store.settlements()).toEqual([
      ["kill", "c1", { code: "ERR_PAYMENT_DECLINED", message: "declined" }],
    ]);
    expect(records(recorded)).toEqual([["rejected", SEVERITY.warn, "Message dead-lettered", "dead"]]);
    expect(recorded.endings[0]!.detail.error).toMatchObject({ code: "ERR_PAYMENT_DECLINED" });
    expect(recorded.warnings).toEqual([]);
  });

  it("dead-letters a failure no further run changes on its first delivery, without running a failing onDead again", async () => {
    const store = new FakeStore([claimed()]);
    const refuse = (code: string) => async () => {
      const refused = new InvokeError(code, "never read");
      markUnretryable(refused);
      throw refused;
    };
    const { host: h, recorded } = host(store, { handler: refuse("ERR_ADDRESS_REFUSED"), onDead: refuse("ERR_AUDIT_REFUSED") });
    await runUntil(worker(store, h, policy({ retry: { attempts: 5 } })), store);
    expect(recorded.handled).toHaveLength(1);
    expect(store.settlements()).toEqual([["kill", "c1", { code: "ERR_ADDRESS_REFUSED", message: "never read" }]]);
    expect(recorded.warnings.filter((w) => w.includes("ERR_AUDIT_REFUSED"))).toHaveLength(1);
  });

  it("dead-letters a failure of the last allowed attempt", async () => {
    const store = new FakeStore([claimed({ attempt: 3 })]);
    const { host: h } = host(store, {
      handler: async () => {
        throw new InvokeError("ERR_UPSTREAM", "down");
      },
    });
    await runUntil(worker(store, h), store);
    expect(store.settlements()).toEqual([["kill", "c1", { code: "ERR_UPSTREAM", message: "down" }]]);
  });

  it("writes retried then dead for a message that fails once and is then dead-lettered", async () => {
    const store = new FakeStore([claimed(), claimed({ claim: "c2", attempt: 3 })]);
    const { host: h, recorded } = host(store, {
      handler: async () => {
        throw new TypeError("no rate");
      },
    });
    await runUntil(worker(store, h), store, 2);
    expect(records(recorded)).toEqual([
      ["failed", SEVERITY.warn, "Attempt failed; it will be retried", "retried"],
      ["failed", SEVERITY.warn, "Message dead-lettered", "dead"],
    ]);
  });

  it("never says dead when the store fails to mark the message", async () => {
    const store = new FakeStore([claimed({ attempt: 3 })]);
    store.killFails = true;
    const { host: h, recorded } = host(store, {
      handler: async () => {
        throw new InvokeError("ERR_UPSTREAM", "down");
      },
    });
    await runUntil(worker(store, h), store);
    expect(records(recorded)).toEqual([
      ["rejected", SEVERITY.warn, "Attempt failed; it will be retried", undefined],
    ]);
  });

  it("dead-letters a contract violation at once, whatever attempts are left", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h } = host(store, {
      handler: async () => {
        throw new InvokeError("ERR_INPUT_INVALID", "bad inputs");
      },
    });
    await runUntil(worker(store, h), store);
    expect(store.settlements()[0]?.[0]).toBe("kill");
  });

  it("cancels an attempt that overruns its timeout and records ERR_QUEUE_TIMEOUT", async () => {
    const store = new FakeStore([claimed()]);
    let cancelled = false;
    const { host: h } = host(store, {
      handler: (ctx) => {
        ctx.cancellation.onCancelled(() => (cancelled = true));
        return never(ctx);
      },
    });
    await runUntil(worker(store, h, policy({ timeoutMs: 20 })), store);
    expect(cancelled).toBe(true);
    const [[what, , release]] = store.settlements() as [[string, string, ReleaseRequest]];
    expect(what).toBe("release");
    expect(release.error?.code).toBe("ERR_QUEUE_TIMEOUT");
  });

  it("dead-letters without running the handler when a lapsed lease used up the budget", async () => {
    const store = new FakeStore([claimed({ attempt: 4, lapsed: true })]);
    const { host: h, recorded } = host(store);
    await runUntil(worker(store, h), store);
    expect(recorded.handled).toHaveLength(0);
    expect(recorded.dead[0]?.error.code).toBe("ERR_QUEUE_LEASE_EXPIRED");
    expect(store.settlements()[0]?.[0]).toBe("kill");
  });

  it("runs the handler again after a lapsed lease while the budget lasts", async () => {
    const store = new FakeStore([claimed({ attempt: 2, lapsed: true })]);
    const { host: h, recorded } = host(store);
    await runUntil(worker(store, h), store);
    expect(recorded.handled).toHaveLength(1);
    expect(store.settlements()).toEqual([["complete", "c1"]]);
  });

  it("cancels the handler and settles nothing when the lease is lost", async () => {
    const store = new FakeStore([claimed()]);
    store.renewals = ["lost"];
    let cancelled = false;
    const { host: h, recorded } = host(store, {
      handler: (ctx) => {
        ctx.cancellation.onCancelled(() => (cancelled = true));
        return never(ctx);
      },
    });
    const loop = worker(store, h, policy({ leaseMs: 15, lease: durationOfMs(15) }));
    loop.start();
    await expectEventually(() => cancelled);
    await loop.stop();
    expect(store.settlements()).toEqual([]);
    expect(records(recorded)).toEqual([["cancelled", SEVERITY.debug, "Delivery stopped", undefined]]);
  });

  for (const failure of ["throw", "hang"] as const) {
    it(`gives the message up before its lease lapses when renewals ${failure === "throw" ? "fail" : "hang"}`, async () => {
      const store = new FakeStore([claimed()]);
      store.renewalsAfter = failure;
      let cancelledAfterMs: number | undefined;
      const started = performance.now();
      const { host: h, recorded } = host(store, {
        handler: (ctx) => {
          ctx.cancellation.onCancelled(() => (cancelledAfterMs = performance.now() - started));
          return never(ctx);
        },
      });
      const loop = worker(store, h, policy({ leaseMs: 60, lease: durationOfMs(60) }));
      loop.start();
      await expectEventually(() => cancelledAfterMs !== undefined);
      await loop.stop();
      // Given up with a third of the lease left: never after the lease lapsed.
      expect(cancelledAfterMs).toBeLessThan(60);
      expect(store.settlements()).toEqual([]);
      expect(recorded.warnings.some((w) => w.includes("could not be renewed in time"))).toBe(true);
    });
  }

  it("cancels the handler when a cancel is seen at renewal, leaving the store's settlement alone", async () => {
    const store = new FakeStore([claimed()]);
    store.renewals = ["cancelled"];
    let cancelled = false;
    const { host: h, recorded } = host(store, {
      handler: (ctx) => {
        ctx.cancellation.onCancelled(() => (cancelled = true));
        return never(ctx);
      },
    });
    const loop = worker(store, h, policy({ leaseMs: 15, lease: durationOfMs(15) }));
    loop.start();
    await expectEventually(() => cancelled);
    await loop.stop();
    expect(store.settlements()).toEqual([]);
    expect(recorded.dead).toHaveLength(0);
  });

  it("hands an unfinished delivery back at shutdown, its attempt not counted", async () => {
    const store = new FakeStore([claimed()]);
    let cancelled = false;
    const { host: h } = host(store, {
      handler: (ctx) => {
        ctx.cancellation.onCancelled(() => (cancelled = true));
        return never(ctx);
      },
    });
    const loop = worker(store, h, policy({ shutdownGraceMs: 20 }));
    loop.start();
    await expectEventually(() => store.calls.some(([what]) => what === "claim"));
    await loop.stop();
    expect(cancelled).toBe(true);
    expect(store.settlements()).toEqual([
      ["release", "c1", { visibleAfter: durationOfMs(0), error: null, giveBack: true }],
    ]);
  });

  it("waits a bounded time for a handler that ignores its cancellation at shutdown", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h, recorded } = host(store, { handler: () => new Promise(() => undefined) });
    const loop = worker(store, h, policy({ shutdownGraceMs: 10 }));
    loop.start();
    await expectEventually(() => store.calls.some(([what]) => what === "claim"));
    const started = performance.now();
    await loop.stop();
    const waited = performance.now() - started;
    expect(waited).toBeGreaterThanOrEqual(SHUTDOWN_CANCEL_GRACE_MS);
    expect(waited).toBeLessThan(SHUTDOWN_CANCEL_GRACE_MS + 500);
    expect(store.settlements()).toEqual([
      ["release", "c1", { visibleAfter: durationOfMs(0), error: null, giveBack: true }],
    ]);
    expect(recorded.warnings.some((w) => w.includes("did not return within"))).toBe(true);
    expect(records(recorded)).toEqual([["cancelled", SEVERITY.debug, "Delivery stopped", undefined]]);
  });

  it("lets a delivery finish within the shutdown grace", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h } = host(store, {
      handler: () => new Promise((resolve) => setTimeout(resolve, 20)),
    });
    const loop = worker(store, h, policy({ shutdownGraceMs: 500 }));
    loop.start();
    await expectEventually(() => store.calls.some(([what]) => what === "claim"));
    await loop.stop();
    expect(store.settlements()).toEqual([["complete", "c1"]]);
  });

  it("releases a message whose onDead failed, marked dying, after a backoff", async () => {
    const store = new FakeStore([claimed({ attempt: 3 })]);
    const { host: h, recorded } = host(store, {
      handler: async () => {
        throw new InvokeError("ERR_UPSTREAM", "down");
      },
      onDead: async () => {
        throw new Error("audit table missing");
      },
    });
    await runUntil(worker(store, h), store);
    const [[what, , release]] = store.settlements() as [[string, string, ReleaseRequest]];
    expect(what).toBe("release");
    expect(ms(release.visibleAfter)).toBe(400);
    expect(release.dying).toEqual({ code: "ERR_UPSTREAM", message: "down" });
    expect(records(recorded)).toEqual([["failed", SEVERITY.warn, "Dead-letter handler failed", "dying"]]);
  });

  it("goes straight to onDead for a dying message, without running the handler", async () => {
    const dying = { code: "ERR_UPSTREAM", message: "down" };
    const store = new FakeStore([claimed({ attempt: 4, dying })]);
    const { host: h, recorded } = host(store);
    await runUntil(worker(store, h), store);
    expect(recorded.handled).toHaveLength(0);
    expect(recorded.dead).toEqual([{ message: { orderId: "o-1" }, error: dying }]);
    expect(store.settlements()).toEqual([["kill", "c1", dying]]);
  });

  it("dead-letters a body that does not have the message type, onDead seeing a null message", async () => {
    const store = new FakeStore([claimed()]);
    const invalid = { code: "ERR_QUEUE_MESSAGE_INVALID", message: "missing orderId" };
    const { host: h, recorded } = host(store, { read: () => ({ ok: false, error: invalid }) });
    await runUntil(worker(store, h), store);
    expect(recorded.handled).toHaveLength(0);
    expect(recorded.dead).toEqual([{ message: null, error: invalid }]);
    expect(store.settlements()).toEqual([["kill", "c1", invalid]]);
  });

  it("keeps running through a store outage, backing off and recovering on its own", async () => {
    const store = new FakeStore([claimed()]);
    store.claimFailures = 2;
    const { host: h, recorded } = host(store);
    await runUntil(worker(store, h), store);
    expect(store.calls.filter(([what]) => what === "claim-failed")).toHaveLength(2);
    expect(store.settlements()).toEqual([["complete", "c1"]]);
    expect(recorded.warnings.filter((w) => w.includes("claiming from the queue failed"))).toHaveLength(2);
  });
});

/** Calls a kind marking codes `retryable`, as the kernel writes one into the attempt
 *  it runs under: `outcome` is the code it failed with, if any. */
function send(ctx: InvokeContext, outcome?: { code: string; notSent: boolean }): void {
  const settle = ctx.attempt!.enter({ kind: "Acme.Transport", name: "mail" });
  settle(outcome?.notSent ?? false, outcome?.code);
  if (outcome) throw new InvokeError(outcome.code, "the send failed", { recipients: 1 });
}

describe("Queue.Worker attempts that may have taken effect", () => {
  it("re-attempts a failure after which nothing took effect", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h, recorded } = host(store, { handler: async (ctx) => send(ctx, { code: "ERR_NOT_SENT", notSent: true }) });
    await runUntil(worker(store, h), store);
    expect(store.settlements()).toMatchObject([["release", "c1", { giveBack: false, error: { code: "ERR_NOT_SENT" } }]]);
    expect(recorded.withheld).toEqual([]);
  });

  it("dead-letters any other failure at once under its own code, message and data", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h, recorded } = host(store, { handler: async (ctx) => send(ctx, { code: "ERR_UNKNOWN_OUTCOME", notSent: false }) });
    await runUntil(worker(store, h), store);
    const error = { code: "ERR_UNKNOWN_OUTCOME", message: "the send failed", data: { recipients: 1 } };
    expect(recorded.dead).toEqual([{ message: { orderId: "o-1" }, error }]);
    expect(store.settlements()).toEqual([["kill", "c1", error]]);
    expect(recorded.withheld).toEqual([
      {
        "error.type": "ERR_UNKNOWN_OUTCOME",
        "telo.resource.kind": "Acme.Transport",
        "telo.resource.name": "mail",
        "telo.retry.attempt": 1,
        "telo.retry.attempts": 2,
      },
    ]);
  });

  it("dead-letters an attempt whose send succeeded after its timeout", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h } = host(store, {
      handler: (ctx) => new Promise((resolve) => ctx.cancellation.onCancelled(() => resolve(send(ctx)))),
    });
    await runUntil(worker(store, h, policy({ timeoutMs: 20 })), store);
    expect(store.settlements()).toMatchObject([["kill", "c1", { code: "ERR_QUEUE_TIMEOUT" }]]);
  });

  it("says nothing about a withheld retry once the budget is spent", async () => {
    const store = new FakeStore([claimed({ attempt: 3 })]);
    const { host: h, recorded } = host(store, { handler: async (ctx) => send(ctx, { code: "ERR_UNKNOWN_OUTCOME", notSent: false }) });
    await runUntil(worker(store, h), store);
    expect(store.settlements()).toMatchObject([["kill", "c1", { code: "ERR_UNKNOWN_OUTCOME" }]]);
    expect(recorded.withheld).toEqual([]);
  });

  it("marks a message dead under its own failure when onDead failed after a call that may have taken effect", async () => {
    const dying = { code: "ERR_UPSTREAM", message: "down" };
    const store = new FakeStore([claimed({ dying })]);
    const { host: h, recorded } = host(store, {
      onDead: async (_error, ctx) => send(ctx, { code: "ERR_UNKNOWN_OUTCOME", notSent: false }),
    });
    await runUntil(worker(store, h), store);
    expect(store.settlements()).toEqual([["kill", "c1", dying]]);
    expect(recorded.withheld).toMatchObject([{ "error.type": "ERR_UNKNOWN_OUTCOME", "telo.resource.name": "mail" }]);
  });
});

describe("Queue.Worker defer", () => {
  it("hands a deferred delivery back after the wait, its attempt not counted, seeing the handler's result", async () => {
    const store = new FakeStore([claimed({ attempt: 3 })]);
    const seen: unknown[] = [];
    const { host: h } = host(store, {
      handler: async () => ({ ready: false }),
      deferMs: (_delivery, _message, result) => {
        seen.push(result);
        return 2_000;
      },
    });
    await runUntil(worker(store, h), store);
    const [[what, , release]] = store.settlements() as [[string, string, ReleaseRequest]];
    expect(what).toBe("release");
    expect(ms(release.visibleAfter)).toBe(2_000);
    expect(release).toMatchObject({ giveBack: true, error: null });
    expect(seen).toEqual([{ ready: false }]);
  });

  it("completes a delivery whose defer answers nothing", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h } = host(store, { deferMs: () => undefined });
    await runUntil(worker(store, h), store);
    expect(store.settlements()).toEqual([["complete", "c1"]]);
  });

  it("treats a defer that throws as the attempt's failure", async () => {
    const store = new FakeStore([claimed()]);
    const { host: h } = host(store, {
      deferMs: () => {
        throw new InvokeError("ERR_QUEUE_DEFER_INVALID", "not a duration");
      },
    });
    await runUntil(worker(store, h), store);
    const [[what, , release]] = store.settlements() as [[string, string, ReleaseRequest]];
    expect(what).toBe("release");
    expect(release.error).toMatchObject({ code: "ERR_QUEUE_DEFER_INVALID" });
    expect(release.giveBack).toBe(false);
  });
});

describe("Queue.Drain", () => {
  it("drains once the queue is processed and the store holds no work, counting outcomes", async () => {
    const store = new FakeStore([claimed(), claimed({ id: "m2", claim: "c2" })]);
    const { host: h, recorded } = host(store);
    const loop = new WorkerLoop("Queue.Drain \"test\"", policy(), h, { untilEmpty: true });
    loops.push(loop);
    loop.start();
    await loop.drained;
    expect(store.settlements()).toEqual([["complete", "c1"], ["complete", "c2"]]);
    expect(loop.counts).toEqual({ completed: 2, deferred: 0, retried: 0, dead: 0 });
    expect(records(recorded).map((record) => record[3])).toEqual(["completed", "completed"]);
  });

  it("answers counts that equal its records grouped by disposition", async () => {
    const store = new FakeStore([
      claimed(),
      claimed({ id: "m2", claim: "c2" }),
      claimed({ id: "m3", claim: "c3", attempt: 3 }),
    ]);
    const { host: h, recorded } = host(store);
    h.runHandler = async (delivery) => {
      if (delivery.messageId !== "m1") throw new TypeError("no rate");
    };
    const loop = new WorkerLoop("Queue.Drain \"test\"", policy(), h, { untilEmpty: true });
    loops.push(loop);
    loop.start();
    await loop.drained;
    const grouped = { completed: 0, deferred: 0, retried: 0, dead: 0 };
    for (const record of records(recorded)) grouped[record[3] as keyof typeof grouped]++;
    expect(loop.counts).toEqual(grouped);
    expect(grouped).toEqual({ completed: 1, deferred: 0, retried: 1, dead: 1 });
  });

  it("keeps polling while the store still reports work, such as a message scheduled for later", async () => {
    const store = new FakeStore([]);
    store.hasWorkAnswers = [true, true, false];
    const { host: h } = host(store);
    const loop = new WorkerLoop("Queue.Drain \"test\"", policy(), h, { untilEmpty: true });
    loops.push(loop);
    loop.start();
    await loop.drained;
    expect(store.calls.filter(([what]) => what === "hasWork")).toHaveLength(3);
  });

  it("warns once, as queue.drain.blocked, when work stays left and nothing can be claimed", async () => {
    vi.useFakeTimers();
    try {
      const store = new FakeStore([]);
      store.hasWorkAnswers = [...Array(40).fill(true), false];
      const { host: h, recorded } = host(store);
      const loop = new WorkerLoop("Queue.Drain \"test\"", policy(), h, { untilEmpty: true });
      loops.push(loop);
      loop.start();
      await vi.advanceTimersByTimeAsync(120_000);
      await loop.drained;
      expect(recorded.warningEvents).toEqual(["queue.drain.blocked"]);
      expect(recorded.warnings[0]).toContain("dead message in a grouped queue parks its group");
    } finally {
      vi.useRealTimers();
    }
  });
});

async function expectEventually(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition never held");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
