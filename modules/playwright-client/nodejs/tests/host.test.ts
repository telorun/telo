import {
  ERR_INVOKE_CANCELLED,
  HOST_CLOCK,
  ManualClock,
  UNCANCELLABLE_CONTEXT,
  celDurationFromNanos,
  createCancellationSource,
} from "@telorun/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { transportFailure } from "../src/wire-failure.js";
import { SESSION, WireServer, answering, hangingUp, remoteHost } from "./client-bench.js";

const TAB = { tab: "t1", url: "https://shop.example/", title: "Shop" };
const CLICK = { session: SESSION, operation: "click", inputs: { target: "#buy" } } as const;
const OPEN = { session: SESSION, options: {} };
const seconds = (count: number) => celDurationFromNanos(BigInt(count) * 1_000_000_000n);
const tick = () => new Promise((resolve) => setImmediate(resolve));

let server: WireServer;
let address: string;
beforeEach(async () => {
  server = new WireServer();
  address = await server.start();
});
afterEach(() => server.stop());

/** Resolves once the server holds `count` requests. */
async function requests(count: number): Promise<void> {
  while (server.received.length < count) await tick();
}

describe("how long a call may take", () => {
  it("is the host's timeout and the operation's own, not the client's ten seconds", async () => {
    const clock = new ManualClock(0);
    const host = await remoteHost({ baseUrl: `http://${address}` }, { clock });
    let answer!: () => void;
    server.answers = [(response) => void (answer = () => answering(200, TAB)(response, undefined as never))];
    const slow = host.perform(CLICK, UNCANCELLABLE_CONTEXT);
    await requests(1);
    clock.advance(20_000);
    answer();
    await expect(slow).resolves.toEqual(TAB);

    server.answers = [() => {}];
    const late = host.perform({ ...CLICK, inputs: { ...CLICK.inputs, timeout: seconds(60) } }, UNCANCELLABLE_CONTEXT);
    let failure: unknown;
    const failed = late.catch((err: unknown) => (failure = err));
    await requests(2);
    clock.advance(179_999);
    await tick();
    expect(failure).toBeUndefined();
    clock.advance(1);
    await failed;
    expect(failure).toMatchObject({ code: "ERR_PLAYWRIGHT_OUTCOME_UNKNOWN", data: { session: SESSION } });
  });
});

describe("a call given up", () => {
  it("aborts its request, except a close, which is finished", async () => {
    const host = await remoteHost({ baseUrl: `http://${address}` });
    let hungUp!: () => void;
    const aborted = new Promise<void>((resolve) => (hungUp = resolve));
    server.answers = [(response) => void response.on("close", hungUp)];
    const performing = createCancellationSource(HOST_CLOCK);
    const performed = expect(host.perform(CLICK, performing.context)).rejects.toMatchObject({ code: ERR_INVOKE_CANCELLED });
    await requests(1);
    performing.cancel("step timeout");
    await performed;
    await aborted;

    let answer!: () => void;
    server.answers = [(response) => void (answer = () => response.writeHead(204).end())];
    const closing = createCancellationSource(HOST_CLOCK);
    const closed = host.close({ session: SESSION }, closing.context);
    await requests(2);
    closing.cancel("step timeout");
    answer();
    await expect(closed).resolves.toBeUndefined();
  });
});

describe("a request that reached nobody", () => {
  it.each([
    ["a name that does not resolve", { baseUrl: "http://browsers.invalid" }],
    ["a port nothing listens on", { baseUrl: "http://127.0.0.1:2", retry: { attempts: 1, initialDelay: 0 } }],
    ["a client with no address", {}],
    ["an address the client's own egress list refuses", { baseUrl: "http://127.0.0.1:2", egress: ["public"] }],
  ])("says that nothing ran: %s", async (_name, client) => {
    const host = await remoteHost(typeof client === "function" ? client() : client);
    const failure = await host.open(OPEN, UNCANCELLABLE_CONTEXT).catch((err: unknown) => err);
    expect(failure).toMatchObject({ code: "ERR_PLAYWRIGHT_HOST_UNREACHABLE", data: { session: SESSION } });
    expect((failure as Error).message).not.toContain(SESSION);
  });

  it("does not say so of a handshake that failed, which proves nothing about what was sent", async () => {
    const host = await remoteHost({ baseUrl: `https://${address}` });
    const failure = await host.open(OPEN, UNCANCELLABLE_CONTEXT).catch((err: unknown) => err);
    expect(failure).toMatchObject({ code: "ERR_PLAYWRIGHT_OUTCOME_UNKNOWN", data: { session: SESSION } });
  });

  // No test can make the network lose a connected peer: the client's own error is given.
  it("says that nothing ran only for a connection never made", () => {
    const failure = (code: string) =>
      transportFailure(SESSION, { code, data: { reason: "connection-reset", cause: "ECONNRESET", host: "browsers.example" } })?.code;
    expect(failure("ERR_NETWORK_UNREACHABLE")).toBe("ERR_PLAYWRIGHT_HOST_UNREACHABLE");
    expect(failure("ERR_NETWORK_CONNECTION_LOST")).toBe("ERR_PLAYWRIGHT_OUTCOME_UNKNOWN");
  });
});

describe("an open the client sends again", () => {
  /** An open whose first answer is lost and whose last try finds nobody listening. */
  async function lostThenRefused(retry: Record<string, unknown>): Promise<unknown> {
    const clock = new ManualClock(0);
    let retrying!: () => void;
    const warned = new Promise<void>((resolve) => (retrying = resolve));
    const host = await remoteHost({ baseUrl: `http://${address}`, retry }, { clock, warned: retrying });
    server.answers = [hangingUp];
    const opened = host.open(OPEN, UNCANCELLABLE_CONTEXT).catch((err: unknown) => err);
    await warned;
    await server.stop();
    while (clock.timerCount() === 0) await tick();
    clock.advance(32_000);
    return opened;
  }

  it("may have been carried out by the try whose answer was lost", async () => {
    expect(await lostThenRefused({ attempts: 1 })).toMatchObject({ code: "ERR_PLAYWRIGHT_OUTCOME_UNKNOWN", data: { session: SESSION } });
  });

  it("is taken for carried out under a policy with a wait of its own", async () => {
    expect(await lostThenRefused({ attempts: 1, retryAfter: seconds(1) })).toMatchObject({ code: "ERR_PLAYWRIGHT_OUTCOME_UNKNOWN" });
  });

  it("keeps the client's own policy, as a read and a close do", async () => {
    const host = await remoteHost({ baseUrl: `http://${address}`, retry: { attempts: 1, initialDelay: 0 } });
    server.answers = [answering(503), answering(200, { session: SESSION, tabs: [] })];
    await expect(host.open(OPEN, UNCANCELLABLE_CONTEXT)).resolves.toEqual({ tabs: [] });
    expect(server.received).toHaveLength(2);
  });
});

it("takes no `replay` to an operation that has none", async () => {
  const host = await remoteHost({ baseUrl: `http://${address}` });
  server.answers = [answering(200, { tabs: [] })];
  await host.perform({ session: SESSION, operation: "list-tabs", inputs: {}, replay: false }, UNCANCELLABLE_CONTEXT);
  expect(server.received[0]!.body.toString()).toBe("{}");
});
