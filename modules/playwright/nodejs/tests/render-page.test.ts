import { ManualClock, type UrlValue, celDurationFromNanos, writeUrlText } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { type OperationName, type PerformRequest, type PlaywrightHost, RenderPage } from "../src/index.js";
import { ControllerBench } from "./controller-bench.js";
import { Bench, SHOP, quiet, shop } from "./engine-bench.js";

const SLOW = "https://slow.example/";
const DRAWN = "https://drawn.example/";
const ROUTED = "https://routed.example/";

/** Rendering over the engine, whose opens may take `openMs` or never end. */
async function rendering({ openMs = 0 }: { openMs?: number } = {}) {
  const bench = await Bench.create({
    ...shop(),
    [SHOP]: { title: "Shop", text: "Welcome", status: 503, headers: { "retry-after": "60" } },
    [SLOW]: { hangs: true },
    [DRAWN]: { withoutResponse: true },
    [ROUTED]: { pushes: "https://routed.example/catalog" },
  });
  // Journaled, so that a session it recorded would show.
  const replica = bench.replica();
  const clock: ManualClock = replica.clock;
  const { engine } = replica;
  const host: PlaywrightHost = {
    abi: () => engine.abi(),
    close: (request, ctx) => engine.close(request, ctx),
    perform: <O extends OperationName>(request: PerformRequest<O>, ctx: Parameters<PlaywrightHost["close"]>[1]) => engine.perform(request, ctx),
    open: async (request, ctx) => {
      const opened = await engine.open(request, ctx);
      if (openMs === Infinity) return new Promise(() => {});
      if (openMs > 0) await new Promise<void>((resolve) => clock.schedule(openMs, resolve));
      return opened;
    },
  };
  const controllers = new ControllerBench(clock);
  const operation = await RenderPage.create({ kind: "Acme.RenderPage", metadata: { name: "render" }, host }, controllers.ctx);
  const caller = controllers.invocation();
  const render = (inputs: { url: string; maxBytes?: number }) =>
    operation.invoke!({ timeout: celDurationFromNanos(10_000_000_000n), ...inputs }, caller.context) as Promise<unknown>;
  return { bench, replica, controllers, caller, render };
}

const overrun = (operation: string, tab: string | null) => ({
  code: "ERR_PLAYWRIGHT_OPERATION_FAILED",
  data: { operation, reason: "timeout", tab },
});

describe("rendering a page", () => {
  it("answers the page as it was served, in a session never recorded and gone afterwards", async () => {
    const { bench, replica, render } = await rendering();
    await expect(render({ url: SHOP })).resolves.toMatchObject({
      url: { host: "shop.example" },
      status: 503,
      headers: { "retry-after": "60" },
      html: expect.stringContaining("Welcome"),
    });
    expect(replica.browser.open).toBe(0);
    expect((await bench.store.scan(0, null, 10)).headers).toEqual([]);
  });

  it("tells the address it was loaded from apart from the one a script left in the tab", async () => {
    const { render } = await rendering();
    const answer = (await render({ url: ROUTED })) as { url: UrlValue; baseUrl: UrlValue };
    expect([writeUrlText(answer.url), writeUrlText(answer.baseUrl)]).toEqual([ROUTED, "https://routed.example/catalog"]);
  });

  it.each([
    ["that cannot be reached", { url: "https://nowhere.example/" }, { code: "ERR_PLAYWRIGHT_OPERATION_FAILED", data: { reason: "navigationFailed" } }],
    ["loaded by no response", { url: DRAWN }, { code: "ERR_PLAYWRIGHT_RESPONSE_MISSING", data: { url: DRAWN } }],
    ["larger than maxBytes", { url: SHOP, maxBytes: 5 }, { code: "ERR_PLAYWRIGHT_CONTENT_TOO_LARGE" }],
  ])("fails for a page %s, leaving no session", async (_which, inputs, failure) => {
    const { replica, render } = await rendering();
    await expect(render(inputs)).rejects.toMatchObject(failure);
    expect(replica.browser.open).toBe(0);
  });

  it("leaves no session when its caller is cancelled", async () => {
    const { replica, controllers, caller, render } = await rendering();
    const cancelled = expect(render({ url: SLOW })).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });
    await quiet();
    expect(replica.browser.open).toBe(1);
    caller.cancel();
    await cancelled;
    await controllers.settled();
    expect(replica.browser.open).toBe(0);
  });

  it("fails as a timeout of the open when that never ends", async () => {
    const { bench, replica, render } = await rendering({ openMs: Infinity });
    const failed = expect(render({ url: SHOP })).rejects.toMatchObject(overrun("open-session", null));
    await quiet();
    await bench.advance(10_000);
    await failed;
    expect(replica.browser.open).toBe(0);
  });

  it("gives the navigation only the time the open left", async () => {
    const { bench, replica, render } = await rendering({ openMs: 9_000 });
    let settled = false;
    const failed = expect(render({ url: SLOW }).finally(() => (settled = true))).rejects.toMatchObject(overrun("navigate", "t1"));
    await quiet();
    await bench.advance(9_000);
    await bench.advance(999);
    expect(settled).toBe(false);
    await bench.advance(1);
    await failed;
    expect(replica.browser.open).toBe(0);
  });
});
