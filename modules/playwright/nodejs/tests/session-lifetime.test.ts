import { UNCANCELLABLE_CONTEXT, celDurationFromNanos } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import {
  OpenSession,
  RenderPage,
  Session,
  hostOverloaded,
  journalUnavailable,
  outcomeUnknown,
  sessionMisdirected,
} from "../src/index.js";
import { ControllerBench, type Effect } from "./controller-bench.js";
import { Bench, SHOP, quiet } from "./engine-bench.js";
import { type Hook, landsThenRaises, raises } from "./fault-link.js";
import { HostLink } from "./host-link.js";

// The host's own words name no session, so any id stands in an error it did not raise.
const ID = "pws_0000000000000000000000";
const misdirected = sessionMisdirected(ID, 30_000);
const unknown = outcomeUnknown(ID, "the answer was lost");

/** The call takes effect and is never answered. */
const landsUnanswered: Hook = async (call) => {
  await call();
  return new Promise(() => {});
};
const neverAnswered: Hook = () => new Promise(() => {});

/** The kinds that open a session, over a host in memory reached through a link. */
async function setup() {
  const bench = await Bench.create();
  const replica = bench.replica();
  const link = new HostLink(replica.engine);
  const controllers = new ControllerBench(replica.clock);
  const resource = (kind: string) => ({ kind: `Acme.${kind}`, metadata: { name: "shop" }, host: link });
  return {
    replica,
    link,
    controllers,
    openSession: async (): Promise<Effect> => {
      const provider = await Session.create({ ...resource("Session"), openTimeout: celDurationFromNanos(10_000_000_000n) });
      return provider.init!(controllers.ctx) as unknown as Promise<Effect>;
    },
    openOnce: async (invocation = controllers.invocation()) =>
      (await OpenSession.create(resource("OpenSession"), controllers.ctx)).invoke!({}, invocation.context),
    render: async () =>
      (await RenderPage.create(resource("RenderPage"), controllers.ctx)).invoke!({ url: SHOP }, controllers.invocation().context),
    /** Let `ms` pass a quarter second at a time, the first pause between two tries. */
    pass: async (ms: number) => {
      for (let at = 0; at < ms; at += 250) {
        await quiet();
        replica.clock.advance(250);
      }
      await quiet();
    },
  };
}
type World = Awaited<ReturnType<typeof setup>>;

describe("a scoped session", () => {
  it("is one session however often it was asked for, and is closed by its inverse", async () => {
    const { replica, link, controllers, openSession, pass } = await setup();
    link.next("open", raises(misdirected));
    link.next("open", landsThenRaises(journalUnavailable(ID)));
    link.next("open", landsThenRaises(unknown));
    const opening = openSession();
    await pass(1_750);
    const { inverse } = await opening;
    // Each try that landed under an id of its own would have left a browser here.
    expect(replica.browser.open).toBe(1);
    const [{ session }] = controllers.statuses as [{ session: string }];
    await expect(link.perform({ session, operation: "list-tabs", inputs: {} }, UNCANCELLABLE_CONTEXT)).resolves.toBeDefined();
    await inverse();
    expect(replica.browser.open).toBe(0);
    // Closed already, by the host or anyone else holding the id.
    await expect(inverse()).resolves.toBeUndefined();
  });

  it("raises the last failure once openTimeout leaves no time for another attempt", async () => {
    const { link, openSession, pass } = await setup();
    for (let at = 0; at < 20; at++) link.next("open", raises(misdirected));
    const failed = expect(openSession()).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_SESSION_MISDIRECTED" });
    await pass(10_000);
    await failed;
  });

  it("raises an unknown outcome when openTimeout passes in an attempt, and closes the id", async () => {
    const { replica, link, openSession, pass } = await setup();
    link.next("open", landsUnanswered);
    const failed = expect(openSession()).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_OUTCOME_UNKNOWN" });
    await quiet();
    expect(replica.browser.open).toBe(1);
    await pass(10_000);
    await failed;
    expect(replica.browser.open).toBe(0);
  });

  it("closes the id when it cannot report it", async () => {
    const { replica, controllers, openSession } = await setup();
    controllers.ctx.setStatus = () => {
      throw new Error("the status was refused");
    };
    await expect(openSession()).rejects.toThrow("the status was refused");
    expect(replica.browser.open).toBe(0);
  });
});

describe("an open that fails", () => {
  const broken = new Error("the host broke after creating it");

  it.each([
    ["Session", ({ openSession }: World) => openSession()],
    ["OpenSession", ({ openOnce }: World) => openOnce()],
    ["RenderPage", ({ render }: World) => render()],
  ])("leaves no session of %s behind, however often it is attempted", async (_kind, attempt) => {
    const world = await setup();
    for (let at = 0; at < 3; at++) {
      world.link.next("open", landsThenRaises(broken));
      await expect(attempt(world)).rejects.toThrow(broken.message);
      expect(world.replica.browser.open).toBe(0);
    }
  });

  it("is answered without waiting for a close when no try can have opened it", async () => {
    const { link, openSession } = await setup();
    link.next("open", raises(hostOverloaded(1)));
    link.next("close", neverAnswered);
    await expect(openSession()).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_HOST_OVERLOADED" });
  });

  it("closes the id when an earlier try may have opened it", async () => {
    const { replica, link, openSession, pass } = await setup();
    link.next("open", landsThenRaises(unknown));
    link.next("open", raises(hostOverloaded(1)));
    const failed = expect(openSession()).rejects.toMatchObject({ code: "ERR_PLAYWRIGHT_HOST_OVERLOADED" });
    await pass(250);
    await failed;
    expect(replica.browser.open).toBe(0);
  });

  it("is what is raised when the close fails too, which is logged", async () => {
    const { link, controllers, openSession } = await setup();
    link.next("open", landsThenRaises(broken));
    link.next("close", raises(new Error("the host is gone")));
    await expect(openSession()).rejects.toThrow(broken.message);
    expect(controllers.warnings).toHaveLength(1);
  });

  it("does not keep a cancelled caller waiting for the close", async () => {
    const { replica, link, controllers, openOnce } = await setup();
    const caller = controllers.invocation();
    // The host gives up with its caller, once it has opened the session.
    link.next("open", async (open) => {
      await open();
      caller.cancel();
      throw new Error("given up");
    });
    let close!: () => void;
    const held = new Promise<void>((resolve) => (close = resolve));
    link.next("close", (call) => held.then(call));
    await expect(openOnce(caller)).rejects.toThrow("given up");
    expect(replica.browser.open).toBe(1);
    close();
    await controllers.settled();
    expect(replica.browser.open).toBe(0);
  });
});
