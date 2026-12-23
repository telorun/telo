import { HOST_CLOCK, UNCANCELLABLE_CONTEXT, createCancellationSource } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { isSessionId, mintSessionId } from "../src/index.js";
import { Bench, CATALOG, SHOP, quiet } from "./engine-bench.js";
import { landsThenThrows } from "./fault-link.js";

const file = (bytes: number) => ({ name: "a.txt", mediaType: "text/plain", content: new Uint8Array(bytes) });
const notFound = { code: "ERR_PLAYWRIGHT_SESSION_NOT_FOUND" };

it("mints ids of its own shape", () => {
  const ids = new Set(Array.from({ length: 200 }, mintSessionId));
  expect(ids.size).toBe(200);
  expect([...ids].every(isSessionId)).toBe(true);
  expect(isSessionId("pws_short")).toBe(false);
});

describe.each([
  ["journaled", {}],
  ["in memory", { inMemory: true }],
])("opening and closing a session %s", (_where, settings) => {
  it("answers the same session to the same options, and refuses others", async () => {
    const bench = await Bench.create();
    const host = bench.replica(settings);
    const session = await host.open({ locale: "pl-PL", extraHeaders: { "X-Shop": "a" } });
    await host.perform(session, "navigate", { url: SHOP });
    await expect(
      host.engine.open({ session, options: { extraHeaders: { "x-shop": "a" }, locale: "pl-PL", replay: true } }, UNCANCELLABLE_CONTEXT),
    ).resolves.toEqual({ tabs: [{ tab: "t1", url: SHOP, title: "Shop", selected: true }] });
    for (const options of [{}, { locale: "pl-PL", extraHeaders: { "X-Shop": "a" }, replay: false }]) {
      await expect(host.open(options, session)).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_CONFLICT", data: { session } });
    }
    expect(host.browser.open).toBe(1);
  });

  it("never opens an id again once it was closed", async () => {
    const bench = await Bench.create();
    const host = bench.replica(settings);
    const session = await host.open();
    await host.close(session);
    expect(host.browser.open).toBe(0);
    await expect(host.perform(session, "list-tabs", {})).rejects.toMatchObject({ ...notFound, data: { session } });
    await expect(host.close(session)).rejects.toMatchObject(notFound);
    await expect(host.open({}, session)).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_CONFLICT" });
  });

  it("closes a session no call used for the idle timeout, and one past its lifetime however busy", async () => {
    const bench = await Bench.create();
    const host = bench.replica({ ...settings, idleTimeoutMs: 60_000, absoluteLifetimeMs: 150_000 });
    const idle = await host.open();
    const busy = await host.open();
    await bench.advance(50_000);
    await host.perform(busy, "list-tabs", {});
    await bench.advance(15_000);
    await expect(host.perform(idle, "list-tabs", {})).rejects.toMatchObject(notFound);
    for (let at = 65_000; at < 145_000; at += 20_000) {
      await expect(host.perform(busy, "list-tabs", {})).resolves.toBeDefined();
      await bench.advance(20_000);
    }
    await bench.advance(5_000);
    await expect(host.perform(busy, "list-tabs", {})).rejects.toMatchObject(notFound);
    expect(host.browser.open).toBe(0);
  });
});

describe("limits", () => {
  it("refuses a step past maxSteps and an upload past maxUploadBytes, before it is recorded", async () => {
    const bench = await Bench.create();
    const host = bench.replica({ maxSteps: 3, maxUploadBytes: 10 });
    const session = await host.open();
    await host.perform(session, "navigate", { url: SHOP });
    await host.perform(session, "upload-files", { target: "#file", files: [file(6)] });
    await expect(host.perform(session, "upload-files", { target: "#file", files: [file(5)] })).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_SESSION_LIMIT",
      data: { session, limit: "maxUploadBytes" },
    });
    await host.perform(session, "upload-files", { target: "#file", files: [file(4)] });
    await expect(host.perform(session, "press-key", { key: "a" })).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_SESSION_LIMIT",
      data: { session, limit: "maxSteps" },
    });
    // Neither reads nor steps kept out of the journal count, and a replay counts the same.
    await host.perform(session, "press-key", { key: "a" }, { replay: false });
    host.browser.crash();
    await expect(host.perform(session, "press-key", { key: "a" })).rejects.toMatchObject({ data: { limit: "maxSteps" } });
  });

  it("takes 10485760 bytes of files where the host sets no other total, `replay: false` ones uncounted", async () => {
    const bench = await Bench.create();
    const host = bench.replica({ maxUploadBytes: undefined });
    const session = await host.open();
    await host.perform(session, "navigate", { url: SHOP });
    await host.perform(session, "upload-files", { target: "#file", files: [file(10_485_760)] });
    const oneMore = { target: "#file", files: [file(1)] };
    await expect(host.perform(session, "upload-files", oneMore)).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_SESSION_LIMIT",
      data: { session, limit: "maxUploadBytes" },
    });
    await expect(host.perform(session, "upload-files", oneMore, { replay: false })).resolves.toMatchObject({ url: SHOP });
  });

  it("holds maxSessions, a slot being free again once a session is closed", async () => {
    const bench = await Bench.create();
    const host = bench.replica({ maxSessions: 1 });
    const session = await host.open();
    await expect(host.open()).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_HOST_OVERLOADED", data: { maxSessions: 1 } });
    await host.close(session);
    await expect(host.open()).resolves.toBeDefined();
  });

  it("queues maxQueued calls behind the one running, in order, and drops a cancelled one", async () => {
    const bench = await Bench.create();
    const host = bench.replica({ maxQueued: 2 });
    const session = await host.open();
    const held = bench.web.hold("navigate");
    const running = host.perform(session, "navigate", { url: SHOP });
    await held.reached;
    const caller = createCancellationSource(HOST_CLOCK);
    const dropped = host.perform(session, "press-key", { key: "a" }, { ctx: caller.context });
    const queued = host.perform(session, "click", { target: "#catalog" });
    await expect(host.perform(session, "list-tabs", {})).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_SESSION_OVERLOADED",
      data: { session, maxQueued: 2 },
    });
    caller.cancel("no longer wanted");
    await expect(dropped).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });
    held.release();
    await expect(running).resolves.toMatchObject({ url: SHOP });
    await expect(queued).resolves.toMatchObject({ url: CATALOG });
    expect(bench.web.operations()).toEqual(["navigate", "click"]);
  });

  it("refuses an answer past maxBytes, the step it came from standing", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    const session = await host.open();
    await host.perform(session, "navigate", { url: SHOP });
    await expect(host.perform(session, "get-content", { maxBytes: 20 })).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_CONTENT_TOO_LARGE",
      data: { session, operation: "get-content", maxBytes: 20 },
    });
    await expect(host.perform(session, "evaluate", { function: "() => big", maxBytes: 50 })).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_CONTENT_TOO_LARGE",
    });
    await expect(host.perform(session, "evaluate", { function: "() => undefined" })).resolves.toMatchObject({ value: null });
    // Three steps and no failure: a page that changed under the evaluated script diverges.
    delete bench.web.pages[SHOP]!.scripts!["() => big"];
    host.browser.crash();
    await expect(host.perform(session, "list-tabs", {})).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_SESSION_DIVERGED",
      data: { step: 2, operation: "evaluate" },
    });
  });

  it("refuses an address no journal record should hold", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    const session = await host.open();
    await expect(host.perform(session, "navigate", { url: `${SHOP}${"a".repeat(8192)}` })).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_OPERATION_FAILED",
      data: { session, tab: null, operation: "navigate", reason: "navigationFailed" },
    });
    expect(bench.web.performed).toEqual([]);
  });
});

describe("a host with no journal", () => {
  it("answers a crashed session as lost until it is closed", async () => {
    const bench = await Bench.create();
    const host = bench.replica({ inMemory: true });
    const session = await host.open();
    host.browser.crash();
    await expect(host.perform(session, "list-tabs", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_LOST", data: { session } });
    await host.close(session);
    await expect(host.perform(session, "list-tabs", {})).rejects.toMatchObject(notFound);
  });
});

describe("a browser that cannot be started", () => {
  it("leaves nothing behind, so the same open succeeds later", async () => {
    const bench = await Bench.create();
    const host = bench.replica({ maxSessions: 1 });
    host.browser.unavailable = true;
    const session = mintSessionId();
    await expect(host.open({}, session)).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE" });
    expect((await bench.store.scan(0, null, 10)).headers).toEqual([]);
    host.browser.unavailable = false;
    await expect(host.open({}, session)).resolves.toBe(session);
  });
});

describe("a step that is cut short", () => {
  it("records a cancelled caller's step as failed", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await first.open();
    await first.perform(session, "navigate", { url: SHOP });
    const held = bench.web.hold("click");
    const caller = createCancellationSource(HOST_CLOCK);
    const cancelled = first.perform(session, "click", { target: "#catalog" }, { ctx: caller.context });
    await held.reached;
    caller.cancel("the caller gave up");
    await expect(cancelled).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });
    await first.perform(session, "press-key", { key: "End" });
    await first.engine.stop();
    bench.web.pages[SHOP]!.elements = [];
    await expect(bench.replica().perform(session, "list-tabs", {})).resolves.toBeDefined();
  });

  it.each([
    ["unknown where the session is journaled", {}, "ERR_PLAYWRIGHT_OUTCOME_UNKNOWN"],
    ["lost where it is not", { inMemory: true }, "ERR_PLAYWRIGHT_SESSION_LOST"],
  ])("answers a step the browser crashed under as %s", async (_where, settings, code) => {
    const bench = await Bench.create();
    const host = bench.replica(settings);
    const session = await host.open();
    const held = bench.web.hold("navigate");
    const running = expect(host.perform(session, "navigate", { url: SHOP })).rejects.toMatchObject({ code, data: { session } });
    await held.reached;
    host.browser.crash();
    await running;
  });

  it("answers a step running as the host stops as unknown, and refuses the calls behind it", async () => {
    const bench = await Bench.create();
    const host = bench.replica();
    const session = await host.open();
    const held = bench.web.hold("navigate");
    const running = expect(host.perform(session, "navigate", { url: SHOP })).rejects.toMatchObject({
      code: "ERR_PLAYWRIGHT_OUTCOME_UNKNOWN",
      data: { session },
    });
    await held.reached;
    const waiting = expect(host.perform(session, "list-tabs", {})).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE" });
    await host.engine.stop();
    await Promise.all([running, waiting]);
    await expect(host.open()).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE" });
    await expect(bench.replica().perform(session, "list-tabs", {})).resolves.toMatchObject({ tabs: [{ url: SHOP }] });
  });

  it("withdraws a record in doubt before the host stops", async () => {
    const bench = await Bench.create();
    const first = bench.replica();
    const session = await first.open();
    await first.perform(session, "navigate", { url: SHOP });
    first.link.next("compareAndAppend", landsThenThrows);
    await expect(first.perform(session, "click", { target: "#catalog" })).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE" });
    await first.engine.stop();
    await quiet();
    await expect(bench.replica().perform(session, "list-tabs", {})).resolves.toMatchObject({ tabs: [{ url: SHOP }] });
  });
});

it("refuses a journal with no key to encrypt its records", async () => {
  const bench = await Bench.create();
  expect(() => bench.replica({ encryptionKey: undefined })).toThrowError(
    expect.objectContaining({
      code: "ERR_PLAYWRIGHT_ENCRYPTION_KEY_MISSING",
      message: expect.stringContaining('Acme.Host "browser" sets `journal`'),
    }),
  );
});
