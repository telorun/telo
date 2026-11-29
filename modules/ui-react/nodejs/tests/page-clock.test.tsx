// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetServerClock } from "../src/browser/server-clock.js";
import { reportTimeZone } from "../src/browser/time-zone-report.js";
import { expressionOf } from "./delegated-support.js";
import { render, type Rendered } from "./harness.js";

let rendered: Rendered | undefined;
let visibility: DocumentVisibilityState = "visible";
const WARSAW_MIDNIGHT = "2026-11-06T23:00:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
});
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  forgetServerClock();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (document as { visibilityState?: unknown }).visibilityState;
  document.cookie = "telo-time-zone=; Path=/; Max-Age=0";
});

const at = (instant: string) => vi.setSystemTime(new Date(instant));
const show = (children: unknown[], more: Record<string, unknown> = {}) => render({ path: "/", pages: { "/": { title: "Clock", children: children as never } }, ...more });
/** Past the animation frame the tick that ends `ms` is drawn in. */
const pass = async (r: Rendered, ms: number) => {
  await act(async () => vi.advanceTimersByTime(ms + 50));
  await r.settle();
};
const hide = async (hidden: boolean) => {
  visibility = hidden ? "hidden" : "visible";
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
};
const value = (source: string) => ({ type: "value", value: expressionOf(source), labels: [] });
/** What a node's DOM is rewritten with, counted from now on. */
const watch = (element: Element) => {
  const changes: string[] = [];
  const observer = new MutationObserver((records) => records.forEach(() => changes.push(element.textContent ?? "")));
  observer.observe(element, { childList: true, characterData: true, subtree: true });
  return { changes, stop: () => observer.disconnect() };
};

describe("a site reading the page's clock", () => {
  it("draws `dateIn(clock.now, locale.timeZone)` again only when the date changes in the delivered zone, however often it is evaluated", async () => {
    at("2026-11-06T22:59:55Z");
    rendered = await show([value("dateIn(clock.now, locale.timeZone)")], { timeZone: "Europe/Warsaw" });
    const day = rendered.part("value");
    expect(day.textContent).toBe("2026-11-06");
    const seen = watch(day);
    await pass(rendered, 4_000);
    expect(seen.changes).toEqual([]);
    await pass(rendered, 2_000);
    expect(seen.changes).toEqual(["2026-11-07"]);
    expect(Date.now()).toBeGreaterThan(Date.parse(WARSAW_MIDNIGHT));
    seen.stop();
  });

  it("draws a site reading `clock.now` on every tick, all of them one instant", async () => {
    at("2026-11-06T10:00:00Z");
    rendered = await show([value("clock.now"), value("clock.now")]);
    expect(rendered.parts("value").map((each) => each.textContent)).toEqual(["2026-11-06T10:00:00Z", "2026-11-06T10:00:00Z"]);
    await pass(rendered, 3_000);
    expect(rendered.parts("value").map((each) => each.textContent)).toEqual(["2026-11-06T10:00:03Z", "2026-11-06T10:00:03Z"]);
  });

  it("starts no tick while nothing on the page reads `clock`", async () => {
    at("2026-11-06T10:00:00Z");
    const timers = vi.getTimerCount();
    rendered = await show([value("1 + 1"), { type: "text", text: "Still" }]);
    await pass(rendered, 5_000);
    expect(vi.getTimerCount()).toBe(timers);
  });

  it("is not evaluated under content whose `visible` is false until that content is drawn, then at the tick that draws it", async () => {
    at("2026-11-06T10:00:00Z");
    rendered = await show([
      { type: "box", visible: expressionOf('clock.now >= timestamp("2026-11-06T10:00:05Z")'), children: [value("clock.now")] },
    ]);
    const inner = rendered.part("value");
    const stale = inner.textContent;
    expect(stale).toBe("2026-11-06T10:00:00Z");
    await pass(rendered, 3_000);
    expect(inner.textContent).toBe(stale);
    await pass(rendered, 2_000);
    expect(inner.textContent).toBe("2026-11-06T10:00:05Z");
    await pass(rendered, 1_000);
    expect(inner.textContent).toBe("2026-11-06T10:00:06Z");
  });

  it("pauses while the document is hidden, and is drawn at once on its return", async () => {
    at("2026-11-06T10:00:00Z");
    rendered = await show([value("clock.now")]);
    await pass(rendered, 2_000);
    await hide(true);
    await pass(rendered, 30_000);
    expect(rendered.part("value").textContent).toBe("2026-11-06T10:00:02Z");
    await hide(false);
    await rendered.settle();
    expect(rendered.part("value").textContent).toBe("2026-11-06T10:00:32Z");
    await pass(rendered, 1_000);
    expect(rendered.part("value").textContent).toBe("2026-11-06T10:00:33Z");
  });

  it("is drawn on a clock corrected by the server's `telo-clock-now`, so a relative time stays right with the device an hour wrong", async () => {
    const server = new Date("2026-11-06T12:00:00Z");
    at("2026-11-06T13:00:00Z");
    const ago = new Date(server.getTime() - 3 * 60_000).toISOString();
    rendered = await show([{ type: "time", value: { value: ago }, relative: true }, value("clock.now")], { serverClock: () => server.toISOString() });
    expect(rendered.part("time").textContent).toBe("3 minutes ago");
    expect(rendered.part("value").textContent).toMatch(/^2026-11-06T12:00:0\dZ$/);
    await pass(rendered, 60_000);
    expect(rendered.part("time").textContent).toBe("4 minutes ago");
  });

  it("reads no `Date` header: a day wrong beside a right `telo-clock-now` still draws the right date", async () => {
    const server = new Date("2026-11-06T12:00:00Z");
    at("2026-11-06T12:00:00Z");
    rendered = await show([value("dateIn(clock.now, 'UTC')")], {
      serverClock: () => server.toISOString(),
      serverDate: () => new Date(server.getTime() + 86_400_000).toUTCString(),
    });
    expect(rendered.part("value").textContent).toBe("2026-11-06");
  });

  it("changes a relative `time` node and an expression comparing the same instant on the same tick", async () => {
    at("2026-11-06T10:00:00Z");
    const instant = "2026-11-06T09:57:00Z";
    rendered = await show([{ type: "time", value: { value: instant }, relative: true }, value(`clock.now >= timestamp("${instant}") + duration("211s") ? "past" : "not yet"`)]);
    expect([rendered.part("time").textContent, rendered.part("value").textContent]).toEqual(["3 minutes ago", "not yet"]);
    await pass(rendered, 30_000);
    expect([rendered.part("time").textContent, rendered.part("value").textContent]).toEqual(["3 minutes ago", "not yet"]);
    await pass(rendered, 1_000);
    expect([rendered.part("time").textContent, rendered.part("value").textContent]).toEqual(["4 minutes ago", "past"]);
  });
});

describe("`locale`", () => {
  const detect = (zone: string) =>
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: zone } as Intl.ResolvedDateTimeFormatOptions);

  it("is the language the document is drawn in and the zone the server resolved, drawn again when the document is revalidated to another zone", async () => {
    detect("Europe/Warsaw");
    reportTimeZone();
    rendered = await show([value("locale.timeZone"), value("locale.lang")], { timeZone: "UTC", lang: "pl" });
    expect(rendered.parts("value").map((each) => each.textContent)).toEqual(["Europe/Warsaw", "pl"]);
    document.cookie = "telo-time-zone=Asia/Tokyo; Path=/";
    detect("Asia/Tokyo");
    await act(async () => window.dispatchEvent(new Event("focus")));
    await rendered.settle();
    expect(rendered.parts("value").map((each) => each.textContent)).toEqual(["Asia/Tokyo", "pl"]);
  });
});
