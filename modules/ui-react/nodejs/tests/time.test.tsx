// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, type Rendered } from "./harness.js";
import { boundTo } from "./delegated-support.js";
import { address, listColumn, navigateTo } from "./spec-nodes.js";

let rendered: Rendered | undefined;
let visibility: DocumentVisibilityState = "visible";
const NOW = new Date("2026-11-06T12:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
  vi.setSystemTime(NOW);
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
});
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.useRealTimers();
  delete (document as { visibilityState?: unknown }).visibilityState;
});

const show = (children: unknown[]) => render({ path: "/", pages: { "/": { title: "Times", children: children as never } } });
const time = (value: unknown, relative: boolean) => ({ type: "time", value: { value }, relative });
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const shown = (r: Rendered) => r.parts("time").map((each) => [each.tagName.toLowerCase(), each.textContent, each.getAttribute("datetime"), each.getAttribute("title")]);
const pass = async (r: Rendered, ms: number) => {
  await act(async () => vi.advanceTimersByTime(ms));
  await r.settle();
};

describe("a time node", () => {
  it("draws a date-time relative to now, the exact time as its tooltip and as its machine-readable time", async () => {
    rendered = await show([time(ago(180), true)]);
    const exact = new Intl.DateTimeFormat(["en"], { dateStyle: "medium", timeStyle: "medium" }).format(new Date(ago(180)));
    expect(shown(rendered)).toEqual([["time", "3 hours ago", "2026-11-06T09:00:00.000Z", exact]]);
  });

  it("is drawn again as the page's clock reaches the next minute while the document is visible, and on its return to it", async () => {
    rendered = await show([time(ago(5), true)]);
    await pass(rendered, 60_000);
    expect(rendered.part("time").textContent).toBe("6 minutes ago");
    visibility = "hidden";
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await pass(rendered, 120_000);
    expect(rendered.part("time").textContent).toBe("6 minutes ago");
    visibility = "visible";
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await rendered.settle();
    expect(rendered.part("time").textContent).toBe("8 minutes ago");
  });

  it("draws a date or a date-time absolute in the viewer's language and zone, and a value that is no date as its text", async () => {
    rendered = await show([time("2026-11-05", false), time("2026-11-05T16:20:00Z", false), time("not yet", true), time(null, true)]);
    const absolute = new Intl.DateTimeFormat(["en"], { dateStyle: "medium", timeStyle: "short" }).format(new Date("2026-11-05T16:20:00Z"));
    expect(shown(rendered)).toEqual([
      ["time", "Nov 5, 2026", "2026-11-05", null],
      ["time", absolute, "2026-11-05T16:20:00.000Z", null],
      ["span", "not yet", null, null],
    ]);
  });
});

describe("a list", () => {
  it("styles each row by its rowStyle and each cell by its column's style, and draws a time column as a time node does", async () => {
    const row = (...path: string[]) => boundTo("row", ...path);
    rendered = await show([
      {
        type: "list",
        rowActionsDisplay: "auto",
        rows: { value: [{ op: "added", text: "two files", at: ago(60) }, { op: "context", text: "Split", at: ago(1440) }] },
        rowStyle: { by: row("op"), cases: { added: "success", removed: "danger" } },
        columns: [
          listColumn("Line", { value: row("text"), labels: [] }, { style: { by: row("op"), cases: { context: "muted" }, default: "strong" } }),
          listColumn("When", { type: "time", value: row("at"), relative: true }),
        ],
      },
    ]);
    const rows = rendered.parts("table-row");
    expect(rows.map((each) => [each.getAttribute("data-style"), ...[...each.children].map((cell) => [cell.getAttribute("data-style"), cell.textContent])])).toEqual([
      ["success", ["strong", "two files"], [null, "1 hour ago"]],
      [null, ["muted", "Split"], [null, "yesterday"]],
    ]);
  });

  it("draws a link in a cell as anywhere else, and a value or a time leading somewhere as a link of the record", async () => {
    const at = boundTo("row", "at");
    rendered = await show([
      {
        type: "list",
        rowActionsDisplay: "auto",
        rows: { value: [{ at: ago(60) }] },
        columns: [
          listColumn("Link", { type: "link", text: "Open", to: navigateTo(address("/")), button: null }),
          listColumn("Value", { value: at, labels: [], to: navigateTo(address("/")) }),
          listColumn("Time", { type: "time", value: at, relative: true, to: navigateTo(address("/")) }),
        ],
      },
    ]);
    expect(rendered.parts("link").map((link) => link.getAttribute("data-record"))).toEqual([null, "true", "true"]);
  });
});

describe("a time leading somewhere", () => {
  it("is a link holding the time, and selects the row whose page it opens", async () => {
    const row = (...path: string[]) => boundTo("row", ...path);
    const to = navigateTo(address("/runs/{id}", { id: row("id") }));
    rendered = await render({
      path: "/runs/2",
      pages: {
        "/runs/{id}": {
          title: "Runs",
          children: [
            {
              type: "list",
              rowActionsDisplay: "auto",
              rows: { value: [{ id: "1", at: "2026-11-05" }, { id: "2", at: "2026-11-04" }] },
              columns: [listColumn("When", { type: "time", value: row("at"), relative: false, to })],
            },
          ] as never,
        },
      },
    });
    expect(rendered.parts("link").map((link) => [link.getAttribute("href"), link.querySelector("time")?.getAttribute("datetime")])).toEqual([
      ["/runs/1", "2026-11-05"],
      ["/runs/2", "2026-11-04"],
    ]);
    expect(rendered.parts("table-row").map((each) => each.getAttribute("data-selected"))).toEqual([null, "true"]);
  });
});

describe("the zone a time is drawn in", () => {
  const AT = "2026-11-05T23:30:00Z";
  const inZone = (zone: string) => new Intl.DateTimeFormat(["en"], { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(new Date(AT));
  const tokyo = inZone("Asia/Tokyo");
  const lisbon = inZone("Europe/Lisbon");
  const zoned = (children: unknown[], timeZone?: string) =>
    render({ path: "/", ...(timeZone === undefined ? {} : { timeZone }), pages: { "/": { title: "Times", children: children as never } } });

  it("is the delivered zone for a time node and a time column naming none, and their own when they name one", async () => {
    const row = (...path: string[]) => boundTo("row", ...path);
    rendered = await zoned(
      [
        time(AT, false),
        { ...time(AT, false), timeZone: { value: "Europe/Lisbon" } },
        {
          type: "list",
          rowActionsDisplay: "auto",
          rows: { value: [{ at: AT, zone: "Europe/Lisbon" }] },
          columns: [
            listColumn("Delivered", { type: "time", value: row("at"), relative: false }),
            listColumn("Own", { type: "time", value: row("at"), timeZone: row("zone"), relative: false }),
          ],
        },
      ],
      "Asia/Tokyo",
    );
    const cells = [...rendered.parts("table-cell")].map((cell) => cell.textContent);
    expect([...shown(rendered).slice(0, 2).map((each) => each[1]), ...cells]).toEqual([tokyo, lisbon, tokyo, lisbon]);
    expect(tokyo).not.toBe(lisbon);
  });

  it("counts a relative date from today in the delivered zone", async () => {
    // 12:00 UTC on 2026-11-06 is already the 7th in Auckland and still the 6th in Lisbon.
    rendered = await zoned([time("2026-11-06", true)], "Pacific/Auckland");
    expect(rendered.part("time").textContent).toBe("yesterday");
    rendered.unmount();
    rendered = await zoned([time("2026-11-06", true)], "Europe/Lisbon");
    expect(rendered.part("time").textContent).toBe("today");
  });
});
