import { HOST_CLOCK, celDurationFromNanos, createCancellationSource } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { sessionDigest } from "../src/index.js";
import { Bench, CATALOG, SHOP, type Replica, WRITER_TIMEOUT_MS, quiet } from "./engine-bench.js";
import { landsThenThrows, throwsBeforeLanding } from "./fault-link.js";

const note = (text: string) => ({ target: "#note", text });

/** A session on the shop's page. */
async function browsing(replica: Replica): Promise<string> {
  const session = await replica.open();
  await replica.perform(session, "navigate", { url: SHOP });
  return session;
}

describe("replaying a session", () => {
  it("replays every journaled step at the next call after the host stopped, with no wait", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await first.open({ userAgent: "Acme/1", extraHeaders: { "X-Shop": "a" } });
    await first.perform(session, "navigate", { url: SHOP });
    const { snapshot } = await first.perform(session, "take-snapshot", {});
    const ref = /ref=(e\d+)/.exec(snapshot)![1]!;
    await first.perform(session, "click", { target: ref });
    await first.engine.stop();
    expect(first.browser.open).toBe(0);

    const second = bench.replica();
    bench.web.performed.length = 0;
    await expect(second.perform(session, "get-content", {})).resolves.toMatchObject({ url: CATALOG, title: "Catalog" });
    // The reference was recorded as the locator it named, on the tab it was in.
    expect(bench.web.performed).toMatchObject([
      { operation: "navigate", inputs: { url: SHOP, tab: "t1" } },
      { operation: "click", inputs: { target: "#catalog", tab: "t1" } },
      { operation: "get-content" },
    ]);
    expect(bench.web.opened[1]).toEqual({ userAgent: "Acme/1", extraHeaders: { "x-shop": "a" }, replay: true });
    expect(second.spans).toMatchObject([
      { label: "playwright.replay", outcome: "ok", attributes: { "playwright.replay.outcome": "completed", "playwright.replay.steps": 2 } },
    ]);
    expect(second.measurements).toEqual([
      { name: "playwright.session.active", value: 1 },
      { name: "playwright.replay.duration", value: 0, attributes: { "playwright.replay.outcome": "completed" } },
      { name: "playwright.replay.steps", value: 2 },
    ]);
    await expect(second.perform(session, "click", { target: ref })).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE",
      data: { session, target: ref },
    });
  });

  it("replays after a browser crash within the process", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    const session = await browsing(host);
    host.browser.crash();
    await expect(host.perform(session, "click", { target: "#catalog" })).resolves.toMatchObject({ url: CATALOG });
    expect(bench.web.operations()).toEqual(["navigate", "navigate", "click"]);
  });

  it("replays the step a killed process was in the middle of, and accepts its failure", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    const held = bench.web.hold("click");
    void first.perform(session, "click", { target: "#catalog" });
    await held.reached;
    bench.kill(first);
    // The page changed since: the interrupted click finds nothing.
    bench.web.pages[SHOP]!.elements = [{ target: "#note" }];
    const second = bench.replica();
    await bench.advance(WRITER_TIMEOUT_MS + 5_000);
    await expect(second.perform(session, "type-text", note("a"))).resolves.toMatchObject({ url: SHOP });
    // Its failure is on record now that a later step follows it.
    await second.engine.stop();
    await expect(bench.replica().perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
  });

  it("re-performs a step that failed, whether it fails again or not", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await expect(first.perform(session, "click", { target: "#missing" })).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_OPERATION_FAILED",
      data: { session, tab: "t1", operation: "click", reason: "targetNotFound", cause: "No element matches #missing" },
    });
    await first.perform(session, "type-text", note("a"));
    await first.engine.stop();
    const second = bench.replica();
    bench.web.performed.length = 0;
    await second.perform(session, "get-content", {});
    expect(bench.web.operations()).toEqual(["navigate", "click", "type-text", "get-content"]);
  });

  it("ends a session whose replay diverges, on every host from then on", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await first.perform(session, "type-text", note("hunter2"));
    await first.perform(session, "click", { target: "#catalog" });
    await first.perform(session, "press-key", { key: "End" });
    await first.engine.stop();
    bench.web.pages[SHOP]!.elements = [{ target: "#note" }];
    const diverged = {
      code: "ERR_PLAYWRIGHT_SESSION_DIVERGED",
      data: { session, step: 3, operation: "click", cause: "No element matches #catalog" },
    };
    const second = bench.replica();
    await expect(second.perform(session, "get-content", {})).rejects.toMatchObject(diverged);
    expect(second.browser.open).toBe(0);
    expect(second.spans).toMatchObject([{ outcome: "failed", attributes: { "playwright.replay.outcome": "diverged" } }]);
    await second.engine.stop();
    bench.web.performed.length = 0;
    const third = bench.replica();
    await expect(third.perform(session, "get-content", {})).rejects.toMatchObject(diverged);
    expect(bench.web.performed).toEqual([]);

    // Neither the id nor anything typed or shown can be read from the store.
    const stored = await bench.stored();
    expect(stored).not.toMatch(/pws_|hunter2|#catalog|shop\.example/);
    await third.close(session);
    await expect(third.perform(session, "get-content", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_NOT_FOUND" });
  });

  it("carries on when the caller that set it off is cancelled", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await first.engine.stop();
    const second = bench.replica();
    const held = bench.web.hold("navigate");
    const caller = createCancellationSource(HOST_CLOCK);
    const cancelled = second.perform(session, "click", { target: "#catalog" }, { ctx: caller.context });
    await held.reached;
    caller.cancel("the caller gave up");
    await expect(cancelled).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });
    held.release();
    await expect(second.perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
    expect(bench.web.operations()).toEqual(["navigate", "navigate", "get-content"]);
  });

  it("leaves `replay: false` steps, reads and `replay: false` sessions out of the journal", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await first.perform(session, "click", { target: "#catalog" }, { replay: false });
    await first.perform(session, "take-snapshot", {});
    const unjournaled = await first.open({ replay: false });
    await first.engine.stop();
    expect((await bench.store.scan(0, null, 10)).headers).toHaveLength(1);
    const second = bench.replica();
    bench.web.performed.length = 0;
    await expect(second.perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
    expect(bench.web.operations()).toEqual(["navigate", "get-content"]);
    await expect(second.perform(unjournaled, "get-content", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_NOT_FOUND" });
  });

  it("answers a session it cannot decrypt as lost, and lets it be closed", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await first.engine.stop();
    const second = bench.replica({ encryptionKey: new Uint8Array(32).fill(8) });
    await expect(second.perform(session, "get-content", {})).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_SESSION_LOST",
      data: { session },
    });
    await second.close(session);
    await expect(second.perform(session, "get-content", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_NOT_FOUND" });
  });

  it.each([
    ["name", { host: { kind: "Acme.Host", name: "other" } }],
    ["engine", { browserEngine: "other" }],
  ])("never replays a session another host's %s recorded", async (_member, settings) => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await first.engine.stop();
    bench.web.performed.length = 0;
    const other = bench.replica(settings);
    await expect(other.perform(session, "get-content", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_NOT_FOUND" });
    expect(bench.web.performed).toEqual([]);
  });
});

describe("the last step of a session", () => {
  /** A session whose last step, the click, can never succeed again. */
  async function clickedThrough(replica: Replica, bench: Bench): Promise<string> {
    const session = await browsing(replica);
    await replica.perform(session, "click", { target: "#catalog" });
    bench.web.pages[SHOP]!.elements = [{ target: "#note" }];
    return session;
  }
  const diverged = { code: "ERR_PLAYWRIGHT_SESSION_DIVERGED", data: { step: 2, operation: "click" } };

  it("diverges when it had succeeded and the host stopped", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await clickedThrough(first, bench);
    await first.engine.stop();
    await expect(bench.replica().perform(session, "get-content", {})).rejects.toMatchObject(diverged);
  });

  it("diverges when it had succeeded and the process was killed after its next heartbeat", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await clickedThrough(first, bench);
    await bench.advance(WRITER_TIMEOUT_MS / 3);
    bench.kill(first);
    await bench.advance(WRITER_TIMEOUT_MS + 5_000);
    await expect(bench.replica().perform(session, "get-content", {})).rejects.toMatchObject(diverged);
  });

  it("may fail, with a warning, when the process was killed before its next heartbeat", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await clickedThrough(first, bench);
    bench.kill(first);
    await bench.advance(WRITER_TIMEOUT_MS + 5_000);
    const second = bench.replica();
    await expect(second.perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
    expect(second.warnings).toMatchObject([
      {
        attributes: {
          "playwright.session.digest": expect.stringMatching(/^[0-9a-f]{64}$/),
          "playwright.replay.step": 2,
          "playwright.replay.operation": "click",
          "playwright.replay.reason": "targetNotFound",
        },
      },
    ]);
  });

  it("is logged by the reason it failed for, never by what the script threw", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await first.perform(session, "evaluate", { function: "() => 1" });
    bench.kill(first);
    await bench.advance(WRITER_TIMEOUT_MS + 5_000);
    bench.web.pages[SHOP]!.scripts = {};
    bench.web.pages[SHOP]!.scriptFailure = "the card is 4111 1111 1111 1111";
    const second = bench.replica();
    await second.perform(session, "get-content", {});
    expect(second.warnings).toMatchObject([{ attributes: { "playwright.replay.reason": "scriptFailed" } }]);
    // With its space, which the session's random hex digest never holds.
    expect(JSON.stringify([second.warnings, second.notices, second.spans])).not.toContain("4111 1111");
  });

  it("may fail when the host stopped while it was acting", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    const held = bench.web.hold("click");
    const cut = expect(first.perform(session, "click", { target: "#catalog" })).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_OUTCOME_UNKNOWN",
    });
    await held.reached;
    await first.engine.stop();
    await cut;
    bench.web.pages[SHOP]!.elements = [];
    await expect(bench.replica().perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
  });

  it("diverges when it had succeeded and the browser crashed", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    const session = await clickedThrough(host, bench);
    host.browser.crash();
    await expect(host.perform(session, "get-content", {})).rejects.toMatchObject(diverged);
  });

  it("diverges when it had succeeded in a replay", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await first.perform(session, "click", { target: "#catalog" });
    bench.kill(first);
    await bench.advance(WRITER_TIMEOUT_MS + 5_000);
    const second = bench.replica();
    await second.perform(session, "get-content", {});
    await second.engine.stop();
    bench.web.pages[SHOP]!.elements = [];
    await expect(bench.replica().perform(session, "get-content", {})).rejects.toMatchObject(diverged);
  });

  it("diverges when only its answer was refused", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await expect(first.perform(session, "evaluate", { function: "() => big", maxBytes: 5 })).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_CONTENT_TOO_LARGE",
    });
    await first.engine.stop();
    bench.web.pages[SHOP]!.scripts = {};
    await expect(bench.replica().perform(session, "get-content", {})).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_SESSION_DIVERGED",
      data: { step: 2, operation: "evaluate" },
    });
  });

  it("is recorded as succeeded once, however many steps came before", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    const session = await host.open();
    for (let step = 0; step < 5; step++) await host.perform(session, "press-key", { key: "a" });
    await host.engine.stop();
    const { key } = (await bench.store.scan(0, null, 1)).headers[0]!;
    // The open, five steps, one outcome.
    expect((await host.journal.read(key, 0)).lastId).toBe(7);
  });

  it("is recorded at a later heartbeat when the store refused it", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await clickedThrough(first, bench);
    first.link.next("compareAndAppend", throwsBeforeLanding);
    await bench.advance((2 * WRITER_TIMEOUT_MS) / 3);
    bench.kill(first);
    await bench.advance(WRITER_TIMEOUT_MS + 5_000);
    await expect(bench.replica().perform(session, "get-content", {})).rejects.toMatchObject(diverged);
  });

  it("does not keep a stopping host from releasing the session when it cannot be recorded", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await clickedThrough(first, bench);
    first.link.next("compareAndAppend", throwsBeforeLanding);
    await first.engine.stop();
    await expect(bench.replica().perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
  });
});

describe("a session held elsewhere", () => {
  it("is misdirected while its holder is heard from, and taken over once it is not", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    const second = bench.replica();
    const misdirected = { code: "ERR_PLAYWRIGHT_SESSION_MISDIRECTED", data: { session }, message: expect.stringContaining("30s") };
    await bench.advance(2 * WRITER_TIMEOUT_MS);
    await expect(second.perform(session, "get-content", {})).rejects.toMatchObject(misdirected);
    bench.kill(first);
    await bench.advance(WRITER_TIMEOUT_MS - 10_000);
    await expect(second.perform(session, "get-content", {})).rejects.toMatchObject(misdirected);
    await bench.advance(15_000);
    await expect(second.perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
  });

  it("can be closed from any replica, and its holder then discards its browser", async () => {
    const bench = await Bench.create();
    const holder = bench.replica();
    const session = await browsing(holder);
    await bench.replica().close(session);
    await bench.advance(WRITER_TIMEOUT_MS / 3);
    expect(holder.browser.open).toBe(0);
    await expect(holder.perform(session, "get-content", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_NOT_FOUND" });
  });

  it("is said to have ended, not to be replayed, by a holder that stops after it was closed elsewhere", async () => {
    const bench = await Bench.create();
    const holder = bench.replica();
    const session = await browsing(holder);
    await bench.replica().close(session);
    await holder.engine.stop();
    expect(holder.warnings).toEqual([]);
    expect(holder.notices).toEqual([
      {
        message: "A browser session had already ended when its host stopped; it is not replayed.",
        attributes: { "playwright.session.digest": sessionDigest(session) },
      },
    ]);
  });

  it("is said to go on elsewhere by a holder that stops after another replica took it over", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    first.link.cut();
    await bench.advance(WRITER_TIMEOUT_MS + 5_000);
    await bench.replica().perform(session, "get-content", {});
    first.link.restore();
    first.warnings.length = 0;
    await first.engine.stop();
    expect(first.warnings).toEqual([]);
    expect(first.notices).toMatchObject([
      { message: "Another process had taken a browser session over when its host stopped; it goes on there." },
    ]);
  });

  it("is not found once its holder has been gone for the idle timeout, whoever noticed the loss", async () => {
    const bench = await Bench.create();
    const first = bench.replica({ idleTimeoutMs: 120_000 });
    const session = await browsing(first);
    bench.kill(first);
    const second = bench.replica({ idleTimeoutMs: 120_000 });
    await bench.advance(100_000);
    // The replica's expiry pass fails the key as lost.
    const other = await second.open();
    await quiet();
    await bench.advance(25_000);
    await expect(second.perform(session, "get-content", {})).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_SESSION_NOT_FOUND",
      data: { session },
    });
    await expect(second.open({}, session)).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_CONFLICT" });
    await expect(second.perform(other, "get-content", {})).resolves.toMatchObject({ url: "about:blank" });
  });

  it("is never replayed when another replica recorded its divergence between the read and the claim", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await first.perform(session, "press-key", { key: "End" });
    await first.engine.stop();
    const page = bench.web.pages[SHOP]!;
    delete bench.web.pages[SHOP];
    const [second, third] = [bench.replica(), bench.replica()];
    // The claim's write waits until the other replica has judged, replayed and diverged.
    third.link.next("compareAndSet", async (claim) => {
      await expect(second.perform(session, "get-content", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_DIVERGED" });
      bench.web.pages[SHOP] = page;
      bench.web.performed.length = 0;
      return claim();
    });
    await expect(third.perform(session, "get-content", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_DIVERGED" });
    expect(bench.web.performed).toEqual([]);
  });
});

describe("a journal that cannot be reached", () => {
  it("does not act on a step whose record was refused, and runs the next one without waiting", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    const session = await browsing(host);
    host.link.next("compareAndAppend", throwsBeforeLanding);
    await expect(host.perform(session, "type-text", note("a"))).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE",
      data: { session },
    });
    await expect(host.perform(session, "click", { target: "#catalog" })).resolves.toMatchObject({ url: CATALOG });
    expect(bench.web.operations()).toEqual(["navigate", "click"]);
  });

  it("withdraws a step whose record landed but was reported failed, so no replay performs it", async () => {
    const bench = await Bench.create();
    const first = bench.replica({ maxSteps: 2 });
    const session = await browsing(first);
    first.link.next("compareAndAppend", landsThenThrows);
    await expect(first.perform(session, "type-text", note("a"))).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE" });
    // It counts toward no limit: this is the second of two.
    await expect(first.perform(session, "click", { target: "#catalog" })).resolves.toMatchObject({ url: CATALOG });
    await first.engine.stop();
    bench.web.performed.length = 0;
    await bench.replica().perform(session, "get-content", {});
    expect(bench.web.operations()).toEqual(["navigate", "click", "get-content"]);
  });

  it("records a failure again when the store refused it", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    // The step's own append goes through; its outcome's does not.
    first.link.next("compareAndAppend", (append) => append());
    first.link.next("compareAndAppend", throwsBeforeLanding);
    await expect(first.perform(session, "click", { target: "#missing" })).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_OPERATION_FAILED" });
    await first.perform(session, "type-text", note("a"));
    await first.engine.stop();
    await expect(bench.replica().perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
  });

  it("answers nothing, reads included, once the lease ran out, and goes on with no replay when it is back", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    const session = await browsing(host);
    host.link.cut();
    await bench.advance(WRITER_TIMEOUT_MS - 5_000);
    await expect(host.perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
    await bench.advance(5_000);
    const unavailable = { code: "ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE", data: { session } };
    await expect(host.perform(session, "get-content", {})).rejects.toMatchObject(unavailable);
    await expect(host.perform(session, "type-text", note("a"), { replay: false })).rejects.toMatchObject(unavailable);
    host.link.restore();
    await expect(host.perform(session, "click", { target: "#catalog" })).resolves.toMatchObject({ url: CATALOG });
    expect(bench.web.operations()).toEqual(["navigate", "get-content", "click"]);
  });

  it("is said to be replayed after the writer timeout by a holder that stops without it", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    await browsing(host);
    host.link.cut();
    await host.engine.stop();
    expect(host.notices).toEqual([]);
    expect(host.warnings.at(-1)).toMatchObject({
      message: "A browser session's journal key could not be released; it is replayed after the journal's writerTimeout.",
    });
  });

  it("closes the browser of a step still acting when the lease runs out", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    const session = await browsing(host);
    const held = bench.web.hold("click");
    const acting = host.perform(session, "click", { target: "#catalog" });
    const answered = expect(acting).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_OUTCOME_UNKNOWN", data: { session } });
    await held.reached;
    host.link.cut();
    await bench.advance(WRITER_TIMEOUT_MS);
    await answered;
    expect(host.browser.open).toBe(0);
    // Back, and nobody took it: replayed, the interrupted click included.
    host.link.restore();
    await expect(host.perform(session, "get-content", {})).resolves.toMatchObject({ url: CATALOG });
  });

  it("discards a browser whose session another replica took over meanwhile", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    first.link.cut();
    await bench.advance(WRITER_TIMEOUT_MS + 5_000);
    const second = bench.replica();
    await second.perform(session, "click", { target: "#catalog" });
    first.link.restore();
    await expect(first.perform(session, "get-content", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_MISDIRECTED" });
    expect(first.browser.open).toBe(0);
    await expect(second.perform(session, "get-content", {})).resolves.toMatchObject({ url: CATALOG });
  });

  it("opens no session, and keeps no browser, when the open cannot be recorded", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    host.link.next("compareAndAppend", throwsBeforeLanding);
    const session = await host.open().then(
      () => undefined,
      (err: { code: string; data: { session: string } }) => err,
    );
    expect(session).toMatchObject({ code: "ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE" });
    expect(host.browser.open).toBe(0);
    await quiet();
    // The same open again, as a caller that lost the answer sends it.
    await expect(host.open({}, session!.data.session)).resolves.toBeDefined();
  });
});

describe("an open whose browser dies while it names the tabs", () => {
  it.each([
    ["journaled", {}, "ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE"],
    ["in memory", { inMemory: true }, "ERR_PLAYWRIGHT_SESSION_LOST"],
  ])("answers a code of the contract, %s", async (_how, settings, code) => {
    const bench = await Bench.create();
    const host = bench.replica(settings);
    const naming = bench.web.hold("tabs");
    const opening = expect(host.open()).rejects.toMatchObject({ code });
    await naming.reached;
    host.browser.crash();
    naming.release();
    await opening;
    expect(host.browser.open).toBe(0);
  });
});

it("holds a step's timeout across a replay", async () => {
  const bench = await Bench.create();
  const first = bench.replica();
  const session = await browsing(first);
  const waiting = first.perform(session, "wait-for", { text: "Sold out", timeout: celDurationFromNanos(5_000_000_000n) });
  const failed = expect(waiting).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_OPERATION_FAILED", data: { reason: "timeout" } });
  await quiet();
  await bench.advance(5_000);
  await failed;
  await first.engine.stop();
  const second = bench.replica();
  const read = second.perform(session, "get-content", {});
  await quiet();
  await bench.advance(5_000);
  await expect(read).resolves.toMatchObject({ url: SHOP });
});
