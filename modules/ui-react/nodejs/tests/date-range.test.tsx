// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpecNode } from "../src/browser/nodes.js";
import { forgetServerClock } from "../src/browser/server-clock.js";
import { loadFixtureComponents, render, wireText, type Rendered } from "./harness.js";
import { display, filterField, filtersNode, formNode, listingNode, rangeField, rangeFilter, rangePresets, todos } from "./spec-nodes.js";

let rendered: Rendered | undefined;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  forgetServerClock();
  vi.useRealTimers();
});

/** Wednesday 2 December 2026, 11:00 in Warsaw: the page's server clock unless a test says otherwise. */
const SERVER = "2026-12-02T10:00:00.000Z";

const show = (children: SpecNode[], options: { path?: string; server?: string; zone?: string } = {}) =>
  render({
    path: options.path ?? "/",
    collections: { "/api/todos": todos.map((todo) => ({ ...todo, startedAt: "2026-12-01T10:00:00Z" })) },
    loadModule: loadFixtureComponents,
    serverClock: () => options.server ?? SERVER,
    timeZoneChoice: options.zone ?? "Europe/Warsaw",
    pages: { "/": { title: "Todos", children } },
  });

/** A bar over a listing paged by Load more. */
const bar = (fields: unknown[], more: Record<string, unknown> = {}, table: Record<string, unknown> = {}) =>
  filtersNode(listingNode({ paging: "more", ...table }), { fields, ...more });

/** The listing's requests, each its query without the page size. */
const reads = (r: Rendered) =>
  r.requests.filter((request) => /^GET \/api\/todos\?/.test(request)).map((request) => request.replace(/^GET \/api\/todos\?limit=2&?/, ""));
const pick = async (r: Rendered, part: string, text: string) => r.click(r.parts(part).find((item) => item.textContent === text)!);
const key = async (r: Rendered, element: Element, name: string) => {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });
  await r.settle();
};
const addressed = (name: string) => new URLSearchParams(window.location.search).get(name);
const startedAt = { property: "startedAt", label: "Started", schema: { type: "string", format: "date-time" }, format: "date-time" };

describe("a date range filter", () => {
  it("sends a preset's days resolved in the delivered zone when the first page is read, and the same days on every later page of that sequence", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-12-06T22:30:00.000Z"));
    rendered = await show([bar([rangeFilter({ ...startedAt, default: "thisWeek" })], {}, { reloadEvery: 5000 })], { server: "2026-12-06T22:30:00.000Z" });
    // Sunday 23:30 in Warsaw: the week ends at the next midnight there, half-open.
    expect(reads(rendered)).toEqual(["startedAt.gte=2026-11-29T23%3A00%3A00Z&startedAt.lt=2026-12-06T23%3A00%3A00Z"]);
    vi.setSystemTime(new Date("2026-12-06T23:30:00.000Z"));
    await rendered.click(rendered.part("load-more"));
    expect(reads(rendered).at(-1)).toBe("cursor=Mg&startedAt.gte=2026-11-29T23%3A00%3A00Z&startedAt.lt=2026-12-06T23%3A00%3A00Z");
    const before = reads(rendered).length;
    await act(async () => vi.advanceTimersByTime(5000));
    await rendered.settle();
    expect(reads(rendered)[before]).toBe("startedAt.gte=2026-12-06T23%3A00%3A00Z&startedAt.lt=2026-12-13T23%3A00%3A00Z");
  });

  it("reads the page's server clock and the delivered zone, never the device's", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    try {
      const yesterday = { type: "value", property: "createdOn", operator: "lte", label: "Created", schema: { type: "string", format: "date" }, pinned: false, control: "auto", values: "all", default: [{ unit: "day", offset: -1 }] };
      rendered = await show([bar([rangeFilter({ default: "today" }), yesterday])], { server: "2026-12-02T23:30:00.000Z", zone: "Asia/Tokyo" });
      expect(reads(rendered)).toEqual(["dueOn.gte=2026-12-03&dueOn.lte=2026-12-03&createdOn.lte=2026-12-02"]);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("steps a preset by its period into days, names a whole week by its number, and does not step an open range", async () => {
    rendered = await show([bar([rangeFilter({ default: "thisWeek", weekNumbers: true })])]);
    expect(rendered.part("range-trigger").textContent).toBe("This week · W49");
    await rendered.click(rendered.part("range-next"));
    expect([reads(rendered).at(-1), rendered.part("range-trigger").textContent]).toEqual(["dueOn.gte=2026-12-07&dueOn.lte=2026-12-13", "Dec 7, 2026 – Dec 13, 2026 · W50"]);
    await rendered.click(rendered.part("range-trigger"));
    await pick(rendered, "range-all-toggle", "All presets");
    await rendered.click(rendered.parts("range-preset").filter((preset) => preset.textContent === "All time").at(-1)!);
    const before = reads(rendered).length;
    expect([rendered.part("range-previous").getAttribute("aria-disabled"), rendered.part("range-next").getAttribute("aria-disabled")]).toEqual(["true", "true"]);
    await rendered.click(rendered.part("range-next"));
    expect([reads(rendered).length, rendered.part("range-trigger").textContent]).toEqual([before, "All time"]);
  });

  it("is kept in the address under its range key, by a preset's name or two days", async () => {
    const kept = { state: { key: "time", address: true, store: { type: "memory" }, fields: ["dueOn"] } };
    rendered = await show([bar([rangeFilter()], kept)], { path: "/?_telo.f.time.dueOn.range=lastMonth" });
    expect([reads(rendered), rendered.part("range-trigger").textContent]).toEqual([["dueOn.gte=2026-11-01&dueOn.lte=2026-11-30"], "Last month"]);
    await rendered.click(rendered.part("range-previous"));
    expect(addressed("_telo.f.time.dueOn.range")).toBe("2026-10-01/2026-10-31");
    await rendered.click(rendered.part("range-trigger"));
    await pick(rendered, "range-preset", "Today");
    expect([addressed("_telo.f.time.dueOn.range"), reads(rendered).at(-1)]).toEqual(["today", "dueOn.gte=2026-12-02&dueOn.lte=2026-12-02"]);
  });

  it("holds a preset of minutes by its name, sends the instants it runs between, and steps it into two instants the address keeps", async () => {
    const last60Minutes = { name: "last60Minutes", label: "Last 60 minutes", from: { period: "minute", offset: -59 }, to: { period: "minute", offset: 0 } };
    const kept = { state: { key: "time", address: true, store: { type: "memory" }, fields: ["startedAt"] } };
    const field = rangeFilter({ ...startedAt, presets: rangePresets({ items: [last60Minutes, ...rangePresets().items], initialPins: ["last60Minutes", "today"] }) });
    rendered = await show([bar([field], kept)], { path: "/?_telo.f.time.startedAt.range=last60Minutes" });
    expect([rendered.part("range-trigger").textContent, reads(rendered)]).toEqual(["Last 60 minutes", ["startedAt.gte=2026-12-02T09%3A01%3A00Z&startedAt.lt=2026-12-02T10%3A01%3A00Z"]]);
    await rendered.click(rendered.part("range-previous"));
    expect([addressed("_telo.f.time.startedAt.range"), reads(rendered).at(-1)]).toEqual(["2026-12-02T08:01:00Z/2026-12-02T09:01:00Z", "startedAt.gte=2026-12-02T08%3A01%3A00Z&startedAt.lt=2026-12-02T09%3A01%3A00Z"]);
    expect(rendered.part("range-trigger").textContent!.replaceAll("\u202f", " ")).toBe("Dec 2, 2026, 9:01 AM – Dec 2, 2026, 10:01 AM");
    // The calendar and the two dates stand on the day the instants touch, which is no choice of today.
    await rendered.click(rendered.part("range-trigger"));
    expect((rendered.part("date-range-from") as HTMLInputElement).value).toBe("2026-12-02");
    expect(rendered.parts("range-preset").map((preset) => preset.getAttribute("data-state"))).toEqual(["off", "off"]);
    await rendered.enter(rendered.part("date-range-to"), "2026-12-03");
    expect(addressed("_telo.f.time.startedAt.range")).toBe("2026-12-02/2026-12-03");
  });

  it("shows two days a preset spans today as that preset, selected in its panel, and as the days again once the preset no longer spans them", async () => {
    const kept = { state: { key: "time", address: true, store: { type: "memory" }, fields: ["dueOn"] } };
    rendered = await show([bar([rangeFilter({ weekNumbers: true })], kept)], { path: "/?_telo.f.time.dueOn.range=2026-11-30/2026-12-06" });
    expect(rendered.part("range-trigger").textContent).toBe("This week · W49");
    await rendered.click(rendered.part("range-trigger"));
    expect(rendered.parts("range-preset").filter((preset) => preset.getAttribute("data-state") === "on").map((preset) => preset.textContent)).toEqual(["This week"]);
    expect(addressed("_telo.f.time.dueOn.range")).toBe("2026-11-30/2026-12-06");
    await rendered.click(rendered.part("range-next"));
    expect(rendered.part("range-trigger").textContent).toBe("Dec 7, 2026 – Dec 13, 2026 · W50");
  });

  it("drops a name its presets lack and rewrites the address, and keeps a cleared range cleared over its default until Reset", async () => {
    const kept = { state: { key: "time", address: true, store: { type: "memory" }, fields: ["dueOn"] } };
    rendered = await show([bar([rangeFilter({ default: "thisWeek" })], kept)], { path: "/?_telo.f.time.dueOn.range=lastDecade" });
    expect([addressed("_telo.f.time.dueOn.range"), reads(rendered)]).toEqual([null, [""]]);
    rendered.unmount();
    rendered = await show([bar([rangeFilter({ default: "thisWeek" })], kept)], { path: "/?_telo.f.time.dueOn.range=" });
    expect([reads(rendered), rendered.part("range-trigger").textContent]).toEqual([[""], "Any time"]);
    await rendered.click(rendered.part("filters-reset"));
    expect([reads(rendered).at(-1), addressed("_telo.f.time.dueOn.range")]).toEqual(["dueOn.gte=2026-11-30&dueOn.lte=2026-12-06", "thisWeek"]);
  });

  it("marks a range typed in the wrong order invalid, and sends nothing for it", async () => {
    rendered = await show([bar([rangeFilter()])]);
    await rendered.click(rendered.part("range-trigger"));
    await rendered.enter(rendered.part("date-range-from"), "2026-12-10");
    await rendered.enter(rendered.part("date-range-to"), "2026-12-05");
    expect([rendered.part("range-control").getAttribute("data-invalid"), reads(rendered).at(-1)]).toEqual(["true", ""]);
  });

  it("warns of a range longer than `warnLongerThan` and still applies it", async () => {
    rendered = await show([bar([rangeFilter({ default: "thisWeek", warnLongerThan: { unit: "day", count: 3 } })])]);
    expect([rendered.part("field-warning").textContent, reads(rendered)]).toEqual(["Longer than 3 days", ["dueOn.gte=2026-11-30&dueOn.lte=2026-12-06"]]);
  });

  it("is the chip under `controls: chips`, opening its panel", async () => {
    rendered = await show([bar([rangeFilter({ default: "thisWeek" })], { placement: { type: "above", ...display, controls: "chips" } })]);
    const chip = rendered.part("filter-chip");
    expect([chip.textContent, chip.getAttribute("data-active"), rendered.parts("range-trigger")]).toEqual(["Due: This week", "true", []]);
    await rendered.click(chip);
    expect([chip.getAttribute("data-state"), rendered.parts("range-panel").length]).toEqual(["open", 1]);
  });

  it("is set from a search box by a preset typed or picked, or by its calendar opened from there", async () => {
    rendered = await show([bar([filterField("text", "contains"), rangeFilter()], { placement: { type: "searchBox", placeholder: wireText("Search") } })]);
    await rendered.enter(rendered.part("search-input"), "dueOn:");
    expect(rendered.parts("combobox-item").map((item) => item.textContent)).toEqual(["Today", "This week", "This month", "Last month", "All time", "Open calendar"]);
    await pick(rendered, "combobox-item", "Open calendar");
    await pick(rendered, "range-preset", "This month");
    expect([rendered.part("search-token").textContent, reads(rendered).at(-1)]).toEqual(["Due: This month", "dueOn.gte=2026-12-01&dueOn.lte=2026-12-31"]);
    await rendered.enter(rendered.part("search-input"), "dueOn:2026-10-05/2026-10-09");
    await key(rendered, rendered.part("search-input"), "Enter");
    expect([rendered.part("search-token").textContent, reads(rendered).at(-1)]).toEqual(["Due: Oct 5, 2026 – Oct 9, 2026", "dueOn.gte=2026-10-05&dueOn.lte=2026-10-09"]);
  });
});

describe("a date range's presets", () => {
  it("say why each that cannot be chosen today cannot, and stay focusable", async () => {
    const backwards = { name: "backwards", label: "Backwards", from: { period: "day", offset: 0 }, to: { period: "month", offset: -1 } };
    const presets = rangePresets({ items: [...rangePresets().items, backwards], initialPins: ["thisMonth", "allTime", "backwards"] });
    const schema = { type: "object", properties: { period: { type: "object", required: ["from", "to"], properties: { from: { type: "string", format: "date" }, to: { type: "string", format: "date" } } } } };
    const form = formNode("/api/todos", { schema, fields: [rangeField("period", { presets, maximumLength: { unit: "day", count: 7 } })], state: { address: false, store: { type: "memory" }, fields: ["period"] } });
    rendered = await show([form]);
    await rendered.click(rendered.part("range-trigger"));
    const reasons: string[] = [];
    for (const label of ["This month", "All time", "Backwards"]) {
      const preset = rendered.parts("range-preset").find((each) => each.textContent === label)!;
      await rendered.focus(preset);
      reasons.push(`${preset.getAttribute("aria-disabled")} ${document.activeElement === preset} ${rendered.part("tooltip").textContent}`);
      await rendered.click(preset);
    }
    expect(reasons).toEqual(["true true Longer than the longest range allowed", "true true Needs both a start and an end", "true true Holds no day"]);
    expect(rendered.part("range-trigger").textContent).toBe("Any time");
  });

  it("is labelled in a form with no `parameters`, the label naming its trigger", async () => {
    const schema = { type: "object", properties: { period: { type: "object", properties: { from: { type: "string", format: "date" }, to: { type: "string", format: "date" } } } } };
    rendered = await show([formNode("/api/todos", { schema, fields: [rangeField("period")], state: { address: false, store: { type: "memory" }, fields: ["period"] } })]);
    const label = rendered.part("label");
    expect([label.textContent, rendered.part("range-trigger").getAttribute("aria-labelledby")!.split(" ")[0]]).toEqual(["Period", label.id]);
  });

  it("keep a viewer's pins and default in their own store, followed at once by every control naming them and never in the address", async () => {
    const shared = rangePresets({ state: { key: "periods", store: { type: "local" } } });
    const kept = { state: { key: "time", address: true, store: { type: "memory" }, fields: ["dueOn"] } };
    const schema = { type: "object", properties: { period: { type: "object", properties: { from: { type: "string", format: "date" }, to: { type: "string", format: "date" } } } } };
    const form = formNode("/api/todos", { schema, fields: [rangeField("period", { presets: shared })], state: { address: false, store: { type: "memory" }, fields: ["period"] } });
    rendered = await show([bar([rangeFilter({ presets: shared, default: "thisWeek" })], kept), form]);
    const [filter, field] = rendered.parts("range-trigger");
    await rendered.click(filter);
    // A control writing its own default offers no "Make default".
    await pick(rendered, "range-all-toggle", "All presets");
    expect(rendered.parts("range-make-default")).toEqual([]);
    await rendered.click(rendered.parts("range-pin").find((pin) => pin.getAttribute("aria-label") === "Pin Last month")!);
    // The list of every preset is the innermost layer: the first Escape closes it, the second the panel.
    await rendered.escape();
    expect(rendered.parts("range-all")).toEqual([]);
    expect(rendered.parts("range-panel")).toHaveLength(1);
    await rendered.escape();
    const search = window.location.search;
    await rendered.click(field);
    expect(rendered.parts("range-preset").map((preset) => preset.textContent)).toEqual(["Today", "This week", "This month", "Last month"]);
    await pick(rendered, "range-all-toggle", "All presets");
    await rendered.click(rendered.parts("range-make-default")[0]);
    expect([JSON.parse(localStorage.getItem("telo.ui:/:r:periods")!), window.location.search]).toEqual([{ v: 1, pinned: { lastMonth: true }, default: "today" }, search]);
  });

  it("ignore a kept pin or default naming no preset of theirs, leaving the entry whole for another set of presets naming the key", async () => {
    localStorage.setItem("telo.ui:/:r:periods", JSON.stringify({ v: 1, pinned: { lastMonth: true, gone: true }, default: "gone" }));
    const shared = rangePresets({ state: { key: "periods", store: { type: "local" } } });
    rendered = await show([bar([rangeFilter({ presets: shared })])]);
    expect([rendered.part("range-trigger").textContent, JSON.parse(localStorage.getItem("telo.ui:/:r:periods")!)]).toEqual([
      "Any time",
      { v: 1, pinned: { lastMonth: true, gone: true }, default: "gone" },
    ]);
  });

  it("let two sets of presets naming one key keep a pin only one of them offers", async () => {
    const state = { key: "periods", store: { type: "local" } };
    const [today, thisWeek, , lastMonth] = rangePresets().items;
    const narrow = rangePresets({ items: [today, thisWeek], initialPins: ["today"], state });
    const wide = rangePresets({ items: [thisWeek, lastMonth], initialPins: ["thisWeek"], state });
    localStorage.setItem("telo.ui:/:r:periods", JSON.stringify({ v: 1, pinned: { lastMonth: true } }));
    const schema = { type: "object", properties: { period: { type: "object", properties: { from: { type: "string", format: "date" }, to: { type: "string", format: "date" } } } } };
    const form = formNode("/api/todos", { schema, fields: [rangeField("period", { presets: wide })], state: { address: false, store: { type: "memory" }, fields: ["period"] } });
    // The narrower set reads first.
    rendered = await show([bar([rangeFilter({ presets: narrow })]), form]);
    const [, field] = rendered.parts("range-trigger");
    await rendered.click(field);
    expect(rendered.parts("range-preset").map((preset) => preset.textContent)).toEqual(["This week", "Last month"]);
    expect(JSON.parse(localStorage.getItem("telo.ui:/:r:periods")!)).toEqual({ v: 1, pinned: { lastMonth: true } });
  });
});

describe("a date range field", () => {
  const schema = { type: "object", properties: { period: { type: "object", properties: { from: { type: "string", format: "date" }, to: { type: "string", format: "date" } } } } };
  const reportForm = () =>
    formNode("/api/todos", { schema, fields: [rangeField("period", { weekNumbers: true })], state: { key: "report", address: false, store: { type: "local" }, fields: ["period"] } });
  const typed = (r: Rendered) => [(r.part("date-range-from") as HTMLInputElement).value, (r.part("date-range-to") as HTMLInputElement).value];

  it("keeps a preset by its name, resolved when the form starts, and the clock never moves what it holds", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(SERVER));
    localStorage.setItem("telo.ui:/:v:report", JSON.stringify({ v: 1, values: { period: "lastMonth" } }));
    rendered = await show([reportForm()]);
    await rendered.click(rendered.part("range-trigger"));
    expect([rendered.part("range-trigger").textContent, typed(rendered)]).toEqual(["Last month", ["2026-11-01", "2026-11-30"]]);
    await pick(rendered, "range-preset", "This week");
    expect(JSON.parse(localStorage.getItem("telo.ui:/:v:report")!).values).toEqual({ period: "thisWeek" });
    vi.setSystemTime(new Date("2026-12-07T10:00:00.000Z"));
    await rendered.click(rendered.part("range-trigger"));
    expect([rendered.part("range-trigger").textContent, typed(rendered)]).toEqual(["This week · W49", ["2026-11-30", "2026-12-06"]]);
  });

  it("drops a kept name its presets lack and rewrites the store", async () => {
    localStorage.setItem("telo.ui:/:v:report", JSON.stringify({ v: 1, values: { period: "lastDecade" } }));
    rendered = await show([reportForm()]);
    expect([rendered.part("range-trigger").textContent, JSON.parse(localStorage.getItem("telo.ui:/:v:report")!).values]).toEqual(["Any time", {}]);
  });

  it("is operated by the keyboard alone: a range picked on its calendar, a week by its number, the focus back on the trigger", async () => {
    rendered = await show([reportForm()]);
    const trigger = rendered.part("range-trigger");
    // Enter or Space on the focused trigger presses it, as on any button.
    const press = async () => {
      await rendered!.focus(trigger);
      await rendered!.click(trigger);
    };
    await press();
    const day = (text: string) => rendered!.parts("range-calendar-day").find((cell) => cell.textContent === text)!;
    await rendered.focus(day("2"));
    await key(rendered, day("2"), "Enter");
    await key(rendered, day("2"), "ArrowRight");
    await key(rendered, document.activeElement!, "ArrowRight");
    expect(document.activeElement).toBe(day("4"));
    await key(rendered, day("4"), "Enter");
    expect([rendered.parts("range-panel"), document.activeElement, trigger.textContent]).toEqual([[], trigger, "Dec 2, 2026 – Dec 4, 2026"]);
    await press();
    await rendered.focus(day("7"));
    await key(rendered, day("7"), "ArrowLeft");
    await key(rendered, document.activeElement!, "Enter");
    expect([document.activeElement, trigger.textContent]).toEqual([trigger, "Dec 7, 2026 – Dec 13, 2026 · W50"]);
    await press();
    await rendered.escape();
    expect([rendered.parts("range-panel"), document.activeElement]).toEqual([[], trigger]);
  });
});
