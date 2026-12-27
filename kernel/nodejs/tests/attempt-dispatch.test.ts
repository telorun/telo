import { InvokeError, ManualClock, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { PassThrough } from "stream";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A retried step repeats a call of a kind marking codes `retryable: true` only
 * while nothing may have taken effect: what the kernel writes into the attempt's
 * record, and what clears it.
 */
const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__/attempt-record");
const ANSWERS = Symbol.for("telo.test.attemptAnswers");

interface Call {
  readonly inputs: Record<string, unknown>;
  readonly ctx: InvokeContext;
  readonly context: ResourceContext;
  readonly to: ResourceInstance;
  /** Runs what a holder opening a zone holds. */
  readonly body: () => Promise<unknown>;
}
type Answer = (attempt: number, call: Call) => unknown;

const NOT_SENT = () => new InvokeError("ERR_NOT_SENT", "refused before it was sent");
const UNKNOWN = () => new InvokeError("ERR_UNKNOWN", "the answer was lost");

const dirs: string[] = [];
const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
  delete (globalThis as Record<symbol, unknown>)[ANSWERS];
});

const RETRY = "retry: { attempts: 2, initialDelay: 0s, jitter: none }";

/** An application of `documents` whose controllers answer as `answers` says — a
 *  thrown answer is a returned error — and how often each was called. */
async function application(
  documents: string,
  answers: Record<string, Answer>,
  { targets = "[]", clock }: { targets?: string; clock?: ManualClock } = {},
): Promise<{ kernel: Kernel; calls: Record<string, number>; written: () => string }> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-attempts-")));
  dirs.push(dir);
  await fs.cp(FIXTURE, path.join(dir, "acme"), { recursive: true });
  const app = path.join(dir, "telo.yaml");
  await fs.writeFile(app, `kind: Telo.Application\nmetadata: { name: Attempts, version: 1.0.0 }\nimports: { Acme: ./acme }\ntargets: ${targets}\n---\n${documents.trim()}\n`);
  const calls: Record<string, number> = {};
  (globalThis as Record<symbol, unknown>)[ANSWERS] = async (name: string, call: Call) => {
    calls[name] = (calls[name] ?? 0) + 1;
    const outcome = await answers[name]!(calls[name]!, call);
    if (outcome instanceof Error) throw outcome;
    return outcome ?? {};
  };
  let written = "";
  const stderr = new PassThrough();
  stderr.on("data", (chunk) => (written += String(chunk)));
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, stderr, ...(clock ? { clock } : {}) });
  kernels.push(kernel);
  await kernel.load(app);
  await kernel.boot();
  return { kernel, calls, written: () => written };
}

/** A manual clock on which a wait of no time ends without being stepped. */
class PromptClock extends ManualClock {
  override schedule(...args: Parameters<ManualClock["schedule"]>): () => void {
    const disarm = super.schedule(...args);
    if (args[0] === 0) queueMicrotask(() => this.advance(0));
    return disarm;
  }
}

const job = (step: string) => `kind: Telo.Sequence\nmetadata: { name: job }\nsteps: [{ name: a, ${step}, ${RETRY} }]`;

/** The code the retried step ends with, and how often each resource was called. */
async function outcome(documents: string, answers: Record<string, Answer>): Promise<{ code?: string; calls: Record<string, number> }> {
  const { kernel, calls } = await application(documents, answers);
  const code = await kernel.invoke("Telo.Sequence.job", {}).then(
    () => undefined,
    (err: { code?: string }) => err.code,
  );
  return { ...(code === undefined ? {} : { code }), calls };
}

const SEND = "{ kind: Acme.Send, metadata: { name: send } }";
/** What a call of a held sender ends as, its failure a value. */
const settled = (to: ResourceInstance, ctx?: InvokeContext) => Promise.allSettled([to.invoke!({}, ctx)]);

describe("a call of a kind that marks the failures it proves", () => {
  const sent = (answer: Answer, step = "invoke: !ref send", send = SEND) => outcome(`${send}\n---\n${job(step)}`, { send: answer });

  it("is repeated after a marked failure alone", async () => {
    expect(await sent(NOT_SENT)).toEqual({ code: "ERR_NOT_SENT", calls: { send: 3 } });
    expect(await sent((attempt) => (attempt === 1 ? NOT_SENT() : {}))).toEqual({ calls: { send: 2 } });
    expect(await sent(UNKNOWN)).toEqual({ code: "ERR_UNKNOWN", calls: { send: 1 } });
    expect(await sent(() => new Error("socket closed"))).toEqual({ code: "ERR_EXECUTION_FAILED", calls: { send: 1 } });
  });

  it("is repeated after every failure where it sends a value that clears it, in the call or kept by the resource", async () => {
    const preset = (dryRun: boolean) => `{ kind: Acme.Preset, metadata: { name: send }, dryRun: ${dryRun} }`;
    const kept = (fields: string) => `{ kind: Acme.Send, metadata: { name: send }, ${fields} }`;
    const cases: Record<string, readonly [step: string, send: string, calls: number]> = {
      key: ["invoke: !ref send, inputs: { sendKey: k }", SEND, 3],
      nullKey: ["invoke: !ref send, inputs: { sendKey: null }", SEND, 1],
      listed: [`invoke: !ref send, inputs: { copies: !cel "1 - 1" }`, SEND, 3],
      unlisted: ["invoke: !ref send, inputs: { copies: 1 }", SEND, 1],
      everyItem: ["invoke: !ref send, inputs: { parcels: [{ id: a }, { id: b }] }", SEND, 3],
      oneItemWithout: ["invoke: !ref send, inputs: { parcels: [{ id: a }, {}] }", SEND, 1],
      baked: ["invoke: !ref send", kept("copies: 0"), 3],
      bakedNearer: ["invoke: !ref send", kept("copies: 0, defaults: { copies: 1 }"), 1],
      mapped: ["invoke: !ref send", preset(true), 3],
      mappedUnlisted: ["invoke: !ref send", preset(false), 1],
    };
    const counted: Record<string, number> = {};
    for (const [name, [step, send]] of Object.entries(cases)) counted[name] = (await sent(UNKNOWN, step, send)).calls.send!;
    expect(counted).toEqual(Object.fromEntries(Object.entries(cases).map(([name, [, , calls]]) => [name, calls])));
  });

  it("is not repeated once it was cut off by the step's timeout, unless it had proved that nothing was sent", async () => {
    const clock = new ManualClock(0);
    const late = await application(`${SEND}\n---\n${job("invoke: !ref send, timeout: 5s")}`, { send: () => (clock.advance(6_000), {}) }, { clock });
    await expect(late.kernel.invoke("Telo.Sequence.job", {})).rejects.toMatchObject({ code: "ERR_STEP_TIMEOUT" });
    expect(late.calls).toEqual({ send: 1 });
    expect(await sent(NOT_SENT, "invoke: !ref send, timeout: 5s")).toEqual({ code: "ERR_NOT_SENT", calls: { send: 3 } });
  });

  it("is not entered when its own inputs refuse it", async () => {
    const relay: Answer = async (attempt, { to }) => {
      if (attempt === 1) await expect(to.invoke!({ copies: "many" })).rejects.toMatchObject({ code: "ERR_INPUT_INVALID" });
      return attempt === 1 ? new Error("the relay itself") : {};
    };
    expect(await outcome(`${SEND}\n---\n{ kind: Acme.Relay, metadata: { name: relay }, to: !ref send }\n---\n${job("invoke: !ref relay")}`, { relay, send: () => ({}) })).toEqual({
      calls: { relay: 2 },
    });
  });
});

describe("a holder of such a call", () => {
  const held = (kind: string, holder: Answer, send: Answer, step = "invoke: !ref holder") =>
    outcome(`${SEND}\n---\n{ kind: Acme.${kind}, metadata: { name: holder }, to: !ref send }\n---\n${job(step)}`, { holder, send });
  const ONCE = "invoke: !ref holder, inputs: { key: k, inputs: {} }";

  it("is repeated while its guard failed before the call began, and not after", async () => {
    const guard = (failure: number): Answer => async (attempt, { body }) => {
      if (attempt <= failure) return new Error("the store is down");
      return body();
    };
    expect(await held("Once", guard(1), () => ({}), ONCE)).toEqual({ calls: { holder: 2, send: 1 } });
    expect(await held("Once", guard(1), UNKNOWN, ONCE)).toMatchObject({ calls: { holder: 2, send: 1 } });
  });

  it("is held by a call no manifest writes, by one made without a context, and by any of several at once", async () => {
    const relayed: Record<string, Answer> = {
      passed: async (_attempt, { ctx, to }) => (await settled(to, ctx), new Error("after the call")),
      ambient: async (_attempt, { to }) => (await settled(to), new Error("after the call")),
      several: async (_attempt, { ctx, to }) => (await Promise.all([settled(to, ctx), settled(to, ctx)]), new Error("after the calls")),
    };
    const counts: Record<string, unknown> = {};
    for (const [name, relay] of Object.entries(relayed)) {
      counts[name] = (await held("Relay", relay, (call) => (call === 1 && name === "several" ? NOT_SENT() : UNKNOWN()))).calls;
    }
    expect(counts).toEqual({ passed: { holder: 1, send: 1 }, ambient: { holder: 1, send: 1 }, several: { holder: 1, send: 2 } });
  });

  it("answers for what its own body called where it marks its codes itself", async () => {
    const desk = (failure: () => Error): Answer => async (_attempt, { ctx, to }) => (await settled(to, ctx), await settled(to), failure());
    expect(await held("Desk", desk(NOT_SENT), UNKNOWN)).toEqual({ code: "ERR_NOT_SENT", calls: { holder: 3, send: 6 } });
    expect(await held("Desk", desk(UNKNOWN), NOT_SENT)).toEqual({ code: "ERR_UNKNOWN", calls: { holder: 1, send: 2 } });
  });

  it("is not held by a call it detached", async () => {
    const detached: Promise<unknown>[] = [];
    const fire: Answer = async (attempt, { context, to }) => {
      detached.push(context.runDetached(() => settled(to)) ?? Promise.resolve());
      return attempt === 1 ? new Error("after the detached call") : {};
    };
    expect((await held("Fire", fire, UNKNOWN)).calls.holder).toBe(2);
    await Promise.all(detached);
  });

  it("is held by a task until the effects its run returned have executed", async () => {
    const shipped = (failure: () => Error) =>
      outcome(`{ kind: Acme.Ship, metadata: { name: ship } }\n---\n{ kind: Acme.Relay, metadata: { name: relay } }\n---\n${job("invoke: !ref relay")}`, {
        relay: (_attempt, { context }) => context.run("ship"),
        ship: failure,
      });
    expect((await shipped(NOT_SENT)).calls).toEqual({ relay: 3, ship: 3 });
    expect((await shipped(UNKNOWN)).calls).toEqual({ relay: 1, ship: 1 });
  });
});

describe("a guard around such a call", () => {
  const CALL = "invoke: !ref once, inputs: { key: k, inputs: {} }";
  const flow = (steps: string, name = "flow") => `kind: Telo.Sequence\nmetadata: { name: ${name} }\nsteps: [${steps}]`;
  const LATER = "{ kind: Acme.Relay, metadata: { name: later } }";
  const ONCE = "{ kind: Acme.Once, metadata: { name: once }, to: !ref send }";
  const guarded = (...documents: string[]) => [SEND, ONCE, LATER, ...documents].join("\n---\n");
  const FLOW = flow(`{ name: a, ${CALL} }, { name: b, invoke: !ref later }`);
  const LATE = () => new Error("after the call");
  /** Calls the guard as no manifest writes it, which the check does not judge. */
  const RELAY = "{ kind: Acme.Relay, metadata: { name: relay }, to: !ref once }";
  const failsOnce: Answer = (attempt) => (attempt === 1 ? LATE() : {});

  /** Records a completed body, as every guard does, and replays it. */
  const recording = (): Answer => {
    let recorded: { result: unknown } | undefined;
    return async (_attempt, { body }) => (recorded ??= { result: await body() }).result;
  };

  it("takes the call back once it completed, so what fails after it is repeated and the call replayed", async () => {
    expect(await outcome(guarded(FLOW, job("invoke: !ref flow")), { once: recording(), send: () => ({}), later: failsOnce })).toEqual({
      calls: { once: 2, send: 1, later: 2 },
    });
    const clock = new PromptClock(0);
    const late = await application(
      guarded(FLOW, job("invoke: !ref flow, timeout: 5s")),
      { once: recording(), send: () => ({}), later: (attempt) => (attempt === 1 ? (clock.advance(6_000), {}) : {}) },
      { clock },
    );
    await late.kernel.invoke("Telo.Sequence.job", {});
    expect(late.calls).toEqual({ once: 2, send: 1, later: 2 });
  });

  it("holds the attempt where it failed after its call completed, and while it runs", async () => {
    const lost: Answer = async (_attempt, { body }) => (await body(), new InvokeError("ERR_CLAIM_LOST", "the claim lapsed"));
    expect(await outcome(guarded(job(CALL)), { once: lost, send: () => ({}) })).toEqual({ code: "ERR_CLAIM_LOST", calls: { once: 1, send: 1 } });
    // One its holder started and did not wait for, which made no call yet.
    let release = (): void => {};
    const left = new Promise<void>((resolve) => (release = resolve));
    const abandoned: Promise<unknown>[] = [];
    const leaves: Answer = (_attempt, { ctx, to }) => (abandoned.push(to.invoke!({ key: "k", inputs: {} }, ctx)), LATE());
    const running = await outcome(guarded(RELAY, job("invoke: !ref relay")), { relay: leaves, once: () => left });
    release();
    await Promise.all(abandoned);
    expect(running.calls).toEqual({ relay: 1, once: 1 });
  });

  it("takes nothing back without the key that makes it replay", async () => {
    const relay: Answer = async (_attempt, { ctx, to }) => (await to.invoke!({ key: null, inputs: {} }, ctx), LATE());
    expect((await outcome(guarded(RELAY, job("invoke: !ref relay")), { relay, once: recording(), send: () => ({}) })).calls).toEqual({ relay: 1, once: 1, send: 1 });
  });

  it("recording its key in a transaction completes with the one opened inside the attempt", async () => {
    const tx = (to: string, name = "tx") => `{ kind: Acme.Tx, metadata: { name: ${name} }, db: !ref db, to: !ref ${to} }`;
    const documents = (...rest: string[]) =>
      [SEND, "{ kind: Acme.Db, metadata: { name: db } }", "{ kind: Acme.Joined, metadata: { name: once }, db: !ref db, to: !ref send }", LATER, ...rest].join("\n---\n");
    const body: Answer = (_attempt, call) => call.body();
    const call = `{ name: a, ${CALL} }`;
    const later = "{ name: b, invoke: !ref later }";
    // After the commit.
    const committed = documents(flow(call, "work"), tx("work"), flow(`{ name: a, invoke: !ref tx }, ${later}`), job("invoke: !ref flow"));
    expect((await outcome(committed, { tx: body, once: recording(), send: () => ({}), later: failsOnce })).calls).toEqual({ tx: 2, once: 2, send: 1, later: 2 });
    // Before it: the transaction and the key roll back, and the call does not.
    const rolledBack = documents(flow(`${call}, ${later}`, "work"), tx("work"), job("invoke: !ref tx"));
    expect((await outcome(rolledBack, { tx: body, once: recording(), send: () => ({}), later: failsOnce })).calls).toEqual({ tx: 1, once: 1, send: 1, later: 1 });
    // The attempt is over before the transaction around it.
    const around = documents(RELAY, job("invoke: !ref relay"), tx("job"));
    const relay: Answer = async (_attempt, { ctx, to }) => (await to.invoke!({ key: "k", inputs: {} }, ctx), LATE());
    const { kernel, calls } = await application(around, { tx: body, relay, once: recording(), send: () => ({}) });
    await expect(kernel.invoke("Acme.Tx.tx", {})).rejects.toThrow("after the call");
    expect(calls).toEqual({ tx: 1, relay: 1, once: 1, send: 1 });
  });

  it("takes the call back in the attempts around its own too", async () => {
    const nested = guarded(flow(`{ name: b, ${CALL}, ${RETRY} }`, "inner"), flow("{ name: a, invoke: !ref inner }, { name: b, invoke: !ref later }"), job("invoke: !ref flow"));
    expect(await outcome(nested, { once: recording(), send: () => ({}), later: failsOnce })).toEqual({ calls: { once: 2, send: 1, later: 2 } });
  });
});

describe("nested retries", () => {
  it("block the outer one at once where an inner attempt may have taken effect", async () => {
    const documents = `${SEND}
---
{ kind: Acme.Relay, metadata: { name: relay }, to: !ref send }
---
kind: Telo.Sequence
metadata: { name: inner }
steps: [{ name: b, invoke: !ref relay, ${RETRY} }]
---
${job("invoke: !ref inner")}`;
    const relay: Answer = async (_attempt, { ctx, to }) => to.invoke!({}, ctx);
    expect((await outcome(documents, { relay, send: (attempt) => (attempt === 1 ? NOT_SENT() : UNKNOWN()) })).calls).toEqual({ relay: 2, send: 2 });
    expect((await outcome(documents, { relay, send: NOT_SENT })).calls).toEqual({ relay: 9, send: 9 });
  });
});

describe("a failure of a code marked `retryable: false`", () => {
  const READ = "{ kind: Acme.Read, metadata: { name: read } }";
  const REFUSED = () => new InvokeError("ERR_REFUSED", "that address is never read");
  const AWAY = () => new InvokeError("ERR_AWAY", "no answer");
  const inner = (steps: string) => `${READ}\n---\nkind: Telo.Sequence\nmetadata: { name: inner }\nsteps: [${steps}]\n---\n${job("invoke: !ref inner")}`;

  it("ends every retry it passes through at once", async () => {
    // A wait on this clock never ends, so a loop that armed one would hang.
    const step = await application(`${READ}\n---\n${job("invoke: !ref read")}`.replaceAll("initialDelay: 0s", "initialDelay: 1h"), { read: REFUSED }, { clock: new ManualClock(0) });
    await expect(step.kernel.invoke("Telo.Sequence.job", {})).rejects.toMatchObject({ code: "ERR_REFUSED" });
    expect(step.calls).toEqual({ read: 1 });
    expect(await outcome(inner("{ name: b, invoke: !ref read }"), { read: REFUSED })).toEqual({ code: "ERR_REFUSED", calls: { read: 1 } });
  });

  it("leaves one raised in its place to be repeated, under its own code or another", async () => {
    const caught = inner("{ name: b, try: [{ name: c, invoke: !ref read }], catch: [{ name: d, invoke: !ref away }] }");
    const away = "\n---\n{ kind: Acme.Read, metadata: { name: away } }";
    expect(await outcome(caught + away, { read: REFUSED, away: AWAY })).toEqual({ code: "ERR_AWAY", calls: { read: 3, away: 3 } });
    const thrown = inner(`{ name: b, try: [{ name: c, invoke: !ref read }], catch: [{ name: d, throw: { code: !cel "error.code", message: again } }] }`);
    expect(await outcome(thrown, { read: REFUSED })).toEqual({ code: "ERR_REFUSED", calls: { read: 3 } });
  });
});

describe("a boot entry's retry", () => {
  it("follows the same record, and says on the application's log what it withheld", async () => {
    const { kernel, calls, written } = await application(SEND, { send: UNKNOWN }, { targets: `[{ invoke: !ref send, ${RETRY} }]` });
    await expect(kernel.runTargets()).rejects.toMatchObject({ code: "ERR_UNKNOWN" });
    expect(calls).toEqual({ send: 1 });
    await kernel.teardown();
    expect(written()).toContain("telo.retry.withheld");
  });
});
