import { HOST_CLOCK, createCancellationSource } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { Bench, CATALOG, type Replica, SHOP, WRITER_TIMEOUT_MS, quiet } from "./engine-bench.js";
import { landsThenThrows, throwsBeforeLanding } from "./fault-link.js";

const BEAT_MS = WRITER_TIMEOUT_MS / 3;
const IDLE_MS = 120_000;
const click = { target: "#catalog" };
const notFound = { code: "ERR_PLAYWRIGHT_SESSION_NOT_FOUND" };
const unavailable = { code: "ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE" };

/** A session on the shop's page, idle. */
async function browsing(replica: Replica): Promise<string> {
  const session = await replica.open();
  await replica.perform(session, "navigate", { url: SHOP });
  await quiet();
  return session;
}

/** A process killed now holds its keys until they are stale. */
async function killed(bench: Bench, replica: Replica): Promise<Replica> {
  bench.kill(replica);
  await bench.advance(WRITER_TIMEOUT_MS + 5_000);
  bench.web.performed.length = 0;
  return bench.replica();
}

describe("a session that is another process's by now", () => {
  it.each([
    ["idle timeout, the journal being back", { idleTimeoutMs: IDLE_MS }, true],
    ["idle timeout, the journal still away", { idleTimeoutMs: IDLE_MS }, false],
    ["lifetime, shorter than the other's", { absoluteLifetimeMs: IDLE_MS }, false],
  ])("is not ended at this one's %s", async (_which, settings, back) => {
    const bench = await Bench.create();
    const loser = bench.replica(settings);
    const session = await browsing(loser);
    loser.link.cut();
    await bench.advance(WRITER_TIMEOUT_MS + 5_000);
    const holder = bench.replica();
    await holder.perform(session, "click", click);
    if (back) loser.link.restore();
    await bench.advance(IDLE_MS);
    loser.link.restore();
    await bench.advance(BEAT_MS);
    expect(loser.browser.open).toBe(0);
    await expect(holder.perform(session, "get-content", {})).resolves.toMatchObject({ url: CATALOG });
    expect(bench.web.operations()).toEqual(["navigate", "navigate", "click", "get-content"]);
  });

  it("holds no slot of maxSessions once this one's heartbeat noticed", async () => {
    const bench = await Bench.create();
    const loser = bench.replica({ maxSessions: 1 });
    const session = await browsing(loser);
    await bench.replica().close(session);
    await bench.advance(BEAT_MS);
    await expect(loser.open()).resolves.toBeDefined();
  });

  it("holds neither browser nor slot once a refused record told so", async () => {
    const bench = await Bench.create();
    const loser = bench.replica({ maxSessions: 1 });
    const session = await browsing(loser);
    // The step's own record goes through; its failure's finds the session closed.
    loser.link.next("compareAndAppend", (append) => append());
    loser.link.next("compareAndAppend", async (append) => {
      await bench.replica().close(session);
      return append();
    });
    await expect(loser.perform(session, "click", { target: "#missing" })).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_OPERATION_FAILED" });
    await quiet();
    expect(loser.browser.open).toBe(0);
    await expect(loser.open()).resolves.toBeDefined();
  });

  it("is not replayed here when it was taken while this one prepared to", async () => {
    const bench = await Bench.create();
    const loser = bench.replica();
    const session = await browsing(loser);
    await bench.advance(BEAT_MS);
    loser.browser.crash();
    const holder = bench.replica();
    loser.link.next("read", async (read) => {
      loser.link.cut();
      await bench.advance(WRITER_TIMEOUT_MS + 5_000);
      await holder.perform(session, "list-tabs", {});
      bench.web.performed.length = 0;
      loser.link.restore();
      return read();
    });
    await expect(loser.perform(session, "list-tabs", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_MISDIRECTED" });
    expect(bench.web.performed).toEqual([]);
    expect(loser.browser.open).toBe(0);
  });
});

describe("a step nobody is to repeat", () => {
  it("is withdrawn at once when its record landed but was reported failed", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    first.link.next("compareAndAppend", landsThenThrows);
    await expect(first.perform(session, "click", click)).rejects.toMatchObject(unavailable);
    await quiet();
    const second = await killed(bench, first);
    await expect(second.perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
    expect(bench.web.operations()).toEqual(["navigate", "get-content"]);
  });

  it("is withdrawn at once when its caller was cancelled and the withdrawal was refused", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    const caller = createCancellationSource(HOST_CLOCK);
    first.link.next("compareAndAppend", async (append) => {
      const landed = await append();
      caller.cancel("the caller gave up");
      return landed;
    });
    first.link.next("compareAndAppend", throwsBeforeLanding);
    await expect(first.perform(session, "click", click, { ctx: caller.context })).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });
    await quiet();
    const second = await killed(bench, first);
    await second.perform(session, "get-content", {});
    expect(bench.web.operations()).toEqual(["navigate", "get-content"]);
  });
});

describe("an ended session whose key could not be removed", () => {
  it.each([
    ["it was idle", (bench: Bench) => bench.advance(IDLE_MS)],
    [
      "its caller closed it",
      (_bench: Bench, host: Replica, session: string) => expect(host.close(session)).rejects.toMatchObject(unavailable),
    ],
  ])("is removed at a later heartbeat when %s", async (_why, end) => {
    const bench = await Bench.create();
    const host = bench.replica({ idleTimeoutMs: IDLE_MS, maxSessions: 1 });
    const session = await browsing(host);
    host.link.next("compareAndTruncate", throwsBeforeLanding);
    await end(bench, host, session);
    expect(host.browser.open).toBe(0);
    await bench.advance(BEAT_MS);
    await expect(bench.replica().perform(session, "get-content", {})).rejects.toMatchObject(notFound);
    await expect(host.open()).resolves.toBeDefined();
    expect(bench.web.operations()).toEqual(["navigate"]);
  });

  it("is answered as ended while the lease runs, as unavailable after it, and is never replayed", async () => {
    const bench = await Bench.create();
    const host = bench.replica({ idleTimeoutMs: IDLE_MS });
    const session = await browsing(host);
    await bench.advance(IDLE_MS - 5_000);
    host.link.cut();
    await bench.advance(5_000);
    await expect(host.perform(session, "get-content", {})).rejects.toMatchObject({ ...notFound, data: { session } });
    await expect(host.open({}, session)).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_CONFLICT" });
    await bench.advance(WRITER_TIMEOUT_MS);
    await expect(host.perform(session, "get-content", {})).rejects.toMatchObject(unavailable);
    host.link.restore();
    await expect(host.perform(session, "get-content", {})).rejects.toMatchObject(notFound);
    expect(bench.web.operations()).toEqual(["navigate"]);
    expect(host.browser.open).toBe(0);
  });

  it("can be closed again by its caller", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    const session = await browsing(host);
    host.link.cut();
    await expect(host.close(session)).rejects.toMatchObject(unavailable);
    host.link.restore();
    await expect(host.close(session)).resolves.toBeUndefined();
    await expect(bench.replica().perform(session, "get-content", {})).rejects.toMatchObject(notFound);
  });

  it("is removed, not released to be replayed, by a host that stops", async () => {
    const bench = await Bench.create();
    const host = bench.replica({ idleTimeoutMs: IDLE_MS });
    const session = await browsing(host);
    host.link.next("compareAndTruncate", throwsBeforeLanding);
    await bench.advance(IDLE_MS);
    await host.engine.stop();
    await expect(bench.replica().perform(session, "get-content", {})).rejects.toMatchObject(notFound);
    expect(bench.web.operations()).toEqual(["navigate"]);
  });
});

describe("a replay cut short", () => {
  it("is over at the session's lifetime, and so is the session", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await first.engine.stop();
    const second = bench.replica({ absoluteLifetimeMs: IDLE_MS });
    const held = bench.web.hold("navigate");
    const waiting = expect(second.perform(session, "get-content", {})).rejects.toMatchObject(notFound);
    await held.reached;
    await bench.advance(IDLE_MS);
    await waiting;
    expect(second.browser.open).toBe(0);
    await expect(bench.replica().perform(session, "get-content", {})).rejects.toMatchObject(notFound);
  });

  it("performs nothing more once its host stops, and leaves the session to the next", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await browsing(first);
    await first.engine.stop();
    bench.web.performed.length = 0;
    const second = bench.replica();
    let stopping: Promise<void> | undefined;
    second.link.next("compareAndSet", (claim) => {
      stopping = second.engine.stop();
      return claim();
    });
    await expect(second.perform(session, "get-content", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE" });
    await stopping;
    expect(bench.web.performed).toEqual([]);
    await expect(bench.replica().perform(session, "get-content", {})).resolves.toMatchObject({ url: SHOP });
  });
});
