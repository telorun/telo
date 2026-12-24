import { ManualClock } from "@telorun/sdk";
import { EventEmitter } from "node:events";
import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { Deadline } from "../src/deadline.js";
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
    const request = {
      url: () => url,
      isNavigationRequest: () => true,
      frame: () => this.frame,
      redirectedFrom: () => null,
      resourceType: () => "document",
      failure: () => ({ errorText }),
    };
    await quiet();
    this.emit("request", request);
    await quiet();
    this.begun = undefined;
    for (const listener of this.told) listener();
    this.emit("requestfailed", request);
    await quiet();
    this.address = "chrome-error://chromewebdata/";
    this.emit("framenavigated", this.frame);
  }

  pending = (): object | undefined => this.begun;
  onEnded = (listener: () => void): void => void this.told.push(listener);

  mainFrame = (): object => this.frame;
  isClosed = (): boolean => false;
  url = (): string => this.address;
  title = async (): Promise<string> => "Shop";
  waitForLoadState = async (): Promise<void> => {};
  evaluate = async (): Promise<void> => this.steps.shift()?.();
}

function opened(): { page: LatePage; clock: ManualClock; runScript(): Promise<{ url: string }>; acceptDialog(): Promise<{ url: string }> } {
  const page = new LatePage();
  const clock = new ManualClock(0);
  const tab = new Tab("t1", page as unknown as Page, new OriginRules([new URL(SHOP).origin], undefined), page);
  const call = (): PageCall => {
    const never = new AbortController().signal;
    return new PageCall(tab, new Deadline(clock, { timeoutMs: 60_000, signal: never }, never), clock, new ScriptRunner(undefined as never));
  };
  return {
    page,
    clock,
    runScript: () => call().run("evaluate", { function: "() => {}" }),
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
