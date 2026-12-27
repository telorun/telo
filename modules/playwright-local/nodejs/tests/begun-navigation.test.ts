import { ManualClock, NOOP_LOGGER } from "@telorun/sdk";
import { EventEmitter } from "node:events";
import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { Deadline } from "../src/deadline.js";
import { EgressGate } from "../src/egress-gate.js";
import type { MainFrameNavigation } from "../src/main-frame-navigation.js";
import { OriginRules } from "../src/origin-rules.js";
import { PageCall } from "../src/page-operations.js";
import { ScriptRunner } from "../src/script-runner.js";
import { Tab } from "../src/tab.js";

// A browser orders none of these events before the answer of the script that set them off,
// and no manifest can make it raise them late, so the page here is one that does.

const SHOP = "https://shop.acme.example/";
const REFUSED = "https://ads.acme.example";
/** One turn of the event loop, in which whatever could go on without the page has. */
const quiet = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Chromium's page, answering `evaluate` at once and telling of a navigation only later. */
class LatePage extends EventEmitter implements MainFrameNavigation {
  private address = SHOP;
  private begun: object | undefined;
  private readonly told: Array<() => void> = [];
  private readonly frame = {};
  /** What the script sets off, then what each round trip through the page does. */
  steps: Array<() => void | Promise<void>> = [];

  begin(): void {
    this.begun = {};
  }
  /** The begun navigation to `url` fails, told one event at a time. */
  async fail(url: string, errorText: string): Promise<void> {
    await quiet();
    const request = this.ask(url, errorText);
    await quiet();
    this.begun = undefined;
    for (const listener of this.told) listener();
    this.emit("requestfailed", request);
    await quiet();
    this.showError();
  }
  showError(): void {
    this.address = "chrome-error://chromewebdata/";
    this.emit("framenavigated", this.frame);
  }

  ask(url: string, errorText: string): object {
    const request = {
      url: () => url,
      isNavigationRequest: () => true,
      frame: () => this.frame,
      redirectedFrom: () => null,
      resourceType: () => "document",
      failure: () => ({ errorText }),
    };
    this.emit("request", request);
    return request;
  }
  /** How the page goes to an address it is told to. */
  goto = async (_url: string): Promise<void> => {};

  pending = (): object | undefined => this.begun;
  onEnded = (listener: () => void): void => void this.told.push(listener);

  mainFrame = (): object => this.frame;
  isClosed = (): boolean => false;
  url = (): string => this.address;
  title = async (): Promise<string> => "Shop";
  waitForLoadState = async (): Promise<void> => {};
  evaluate = async (): Promise<void> => this.steps.shift()?.();
}

function opened(rules = new OriginRules([new URL(SHOP).origin], undefined), egress = new EgressGate(undefined, NOOP_LOGGER)) {
  const page = new LatePage();
  const clock = new ManualClock(0);
  const tab = new Tab("t1", page as unknown as Page, rules, egress, page);
  const call = (): PageCall => {
    const never = new AbortController().signal;
    return new PageCall(tab, new Deadline(clock, { timeoutMs: 60_000, signal: never }, never), clock, new ScriptRunner(undefined as never));
  };
  return {
    page,
    clock,
    runScript: () => call().run("evaluate", { function: "() => {}" }),
    navigate: (url: string) => call().run("navigate", { url }),
    acceptDialog: () => call().run("handle-dialog", { accept: true }),
  };
}

const refusal = { detail: { type: "originRefused", origin: REFUSED } };

it("reports a refused navigation whose request is told only after the script and the page answered", async () => {
  const { page, runScript } = opened();
  page.steps = [() => page.begin(), () => void page.fail(`${REFUSED}/next`, "net::ERR_EMPTY_RESPONSE")];
  await expect(runScript()).rejects.toMatchObject(refusal);
});

it("reports one the page begins only once the browser agreed to it, as a step in its history", async () => {
  const { page, runScript } = opened();
  page.steps = [
    () => {},
    () => {},
    () => {
      page.begin();
      void page.fail(`${REFUSED}/back`, "net::ERR_EMPTY_RESPONSE");
    },
  ];
  await expect(runScript()).rejects.toMatchObject(refusal);
});

it("answers a failed navigation on the browser's own page for it, not on the one about to go", async () => {
  const { page, runScript } = opened();
  page.steps = [() => page.begin(), () => void page.fail(`${SHOP}gone`, "net::ERR_CONNECTION_REFUSED")];
  await expect(runScript()).resolves.toMatchObject({ url: "chrome-error://chromewebdata/" });
});

it("waits once for a navigation whose end is never told", async () => {
  const { page, clock, runScript } = opened();
  page.steps = [() => page.begin()];
  const first = runScript();
  await quiet();
  clock.advance(5_000);
  await expect(first).resolves.toMatchObject({ url: SHOP });
  await expect(runScript()).resolves.toMatchObject({ url: SHOP });
});

it("reports one refused under a script that was still running", async () => {
  const { page, runScript } = opened();
  page.steps = [
    async () => {
      page.begin();
      await page.fail(`${REFUSED}/next`, "net::ERR_EMPTY_RESPONSE");
      throw new Error("Execution context was destroyed, most likely because of a navigation");
    },
  ];
  await expect(runScript()).rejects.toMatchObject(refusal);
});

it("reports one refused while a dialog held its script to whoever answers the dialog", async () => {
  const { page, runScript, acceptDialog } = opened();
  page.steps = [
    () =>
      new Promise((resume) => {
        page.begin();
        page.emit("dialog", { type: () => "alert", accept: async () => resume() });
      }),
  ];
  await expect(runScript()).resolves.toMatchObject({ url: SHOP });
  await page.fail(`${REFUSED}/next`, "net::ERR_EMPTY_RESPONSE");
  await expect(acceptDialog()).rejects.toMatchObject(refusal);
});

describe("a navigation whose connection the host's egress list refuses", () => {
  const INTERNAL = "http://127.0.0.1:8080/admin";
  /** What the browser's proxy asks for the page, which this list refuses. */
  const refusing = async (egress: EgressGate): Promise<void> => {
    await expect(egress.connect({ host: "127.0.0.1", port: 8080 }, new AbortController().signal)).rejects.toThrow();
  };
  const publicOnly = () => {
    const egress = new EgressGate(["public"], NOOP_LOGGER);
    return { egress, ...opened(new OriginRules(undefined, undefined), egress) };
  };

  it("is reported when the call to go there fails before the request's end is told", async () => {
    const { page, egress, navigate } = publicOnly();
    page.goto = async (url) => {
      page.ask(url, "net::ERR_EMPTY_RESPONSE");
      await refusing(egress);
      page.showError();
      throw new Error("page.goto: net::ERR_EMPTY_RESPONSE");
    };
    await expect(navigate(INTERNAL)).rejects.toMatchObject({ detail: { type: "egressDenied", url: INTERNAL } });
  });

  it("names an address too long to list without the credentials in it", async () => {
    const { page, egress, navigate } = publicOnly();
    page.goto = async (url) => {
      page.ask(url, "net::ERR_EMPTY_RESPONSE");
      await refusing(egress);
      page.showError();
      throw new Error("page.goto: net::ERR_EMPTY_RESPONSE");
    };
    await expect(navigate(`http://u:${"a".repeat(9000)}@127.0.0.1:8080/admin`)).rejects.toMatchObject({
      detail: { type: "egressDenied", url: "http://***@127.0.0.1:8080/admin" },
    });
  });

  it("is not taken for one refused under an earlier call that now fails for another reason", async () => {
    const { page, egress, runScript } = publicOnly();
    await refusing(egress);
    page.steps = [() => page.begin(), () => void page.fail(INTERNAL, "net::ERR_ABORTED")];
    await expect(runScript()).resolves.toMatchObject({ tab: "t1" });
  });
});
