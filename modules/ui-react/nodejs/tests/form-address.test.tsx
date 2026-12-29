// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { forgetServerClock } from "../src/browser/server-clock.js";
import { boundTo } from "./delegated-support.js";
import { render, type Rendered } from "./harness.js";
import { address, formNode, memoryState, navigateTo, queryNode, rangeField, rangePresets, rangeSurface } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  forgetServerClock();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "telo-clock-now": SERVER } });
/** Wednesday 2 December 2026, 11:00 in Warsaw. */
const SERVER = "2026-12-02T10:00:00.000Z";

const schema = {
  type: "object",
  properties: {
    period: { type: "object", properties: { from: { type: "string", format: "date-time" }, to: { type: "string", format: "date-time" } } },
    region: { type: "string" },
    threshold: { type: "integer", minimum: 0, default: 25 },
    detailed: { type: "boolean" },
  },
};
const input = (property: string, label: string, control = "auto") => ({ type: "input", property, label, description: null, labels: [], control });
const regions = {
  type: "endpoint",
  schema: { type: "object", required: ["value"], properties: { value: { type: "string" }, name: { type: "string" } } },
  value: { root: "row", path: ["value"] },
  label: boundTo("row", "name"),
  query: { from: { type: "string" } },
  url: address("/api/regions", {}, { from: boundTo("query", "from") }),
  pageSize: 2,
};
const controls = (overrides: Record<string, unknown> = {}) =>
  formNode("/unused", {
    id: "Test/controls",
    schema,
    record: null,
    unsaved: "discard",
    afterSubmit: "keep",
    state: memoryState([]),
    parameters: { period: { from: "from", to: "to" }, region: "region", threshold: "threshold", detailed: "detailed" },
    fields: [
      rangeField("period", { presets: rangePresets({ default: "thisWeek" }) }),
      { type: "picker", property: "region", label: "Region", description: null, labels: [], surface: rangeSurface, options: regions },
      input("threshold", "Threshold"),
      input("detailed", "Detailed", "toggle"),
    ],
    ...overrides,
  });

/** Rows read by what the form holds, as a listing or a query naming it reads them. */
const rows = queryNode({ content: [], loading: [], failure: [] }, { id: "rows", form: "Test/controls", schema: { type: "object" }, url: address("/api/rows", {}, { from: boundTo("form", "period", "from"), to: boundTo("form", "period", "to"), threshold: boundTo("form", "threshold") }) });
const link = (text: string, query: Record<string, string>) => ({ type: "link", text, to: navigateTo(address("/", {}, Object.fromEntries(Object.entries(query).map(([name, value]) => [name, { value }])))), button: null });

const answered: { path: string; choices: unknown[]; next: string | null }[] = [];
const show = (path: string, children: unknown[] = [controls(), rows], answers: Record<string, unknown> = {}) =>
  render({
    path,
    timeZoneChoice: "Europe/Warsaw",
    serverClock: () => SERVER,
    answers: { "/api/rows": () => json({}), "/api/regions": () => json({ choices: [{ value: "north", name: "The north" }, { value: "south", name: "The south" }], next: null }), ...answers } as never,
    pages: { "/": { title: "Home", children: children as never }, "/other": { title: "Other", children: [] } },
  });

const search = () => window.location.search;
const reads = () => rendered!.requests.filter((each) => each.startsWith("GET /api/rows")).map((each) => decodeURIComponent(each.slice("GET /api/rows?".length)));
const trigger = () => rendered!.part("range-trigger");
const threshold = () => rendered!.parts("input").at(-1) as HTMLInputElement;
const said = (part: string) => rendered!.parts(part).map((each) => each.textContent);
const named = (part: string, text: string) => rendered!.parts(part).find((each) => each.textContent === text)!;

describe("a form writing to the page's address", () => {
  it("writes a choice as one replaced entry, and what reads the form reads once for it", async () => {
    rendered = await show("/?view=wide");
    expect([trigger().textContent, reads(), rendered.parts("form-reset")]).toEqual(["This week", ["from=2026-11-29T23:00:00Z&to=2026-12-06T23:00:00Z&threshold=25"], []]);
    const entries = window.history.length;
    await rendered.click(trigger());
    await rendered.click(named("range-preset", "This month"));
    expect([search(), window.history.length]).toEqual(["?view=wide&from=thisMonth&to=thisMonth", entries]);
    expect(reads().slice(1)).toEqual(["from=2026-11-30T23:00:00Z&to=2026-12-31T23:00:00Z&threshold=25"]);
    await rendered.click(rendered.part("switch"));
    expect(search()).toBe("?view=wide&from=thisMonth&to=thisMonth&detailed=true");
  });

  it("follows every other change of the address, shows an end that is no day's edge with its time, and steps such a range by its own length", async () => {
    const brushed = { from: "2026-12-01T09:30:00Z", to: "2026-12-01T12:00:00Z" };
    rendered = await show("/?threshold=30", [controls(), rows, link("Brush", brushed)]);
    expect(threshold().value).toBe("30");
    await rendered.click(rendered.parts("link").at(-1)!);
    const shown = new Intl.DateTimeFormat(["en"], { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Warsaw" });
    const text = (from: string, to: string) => `${shown.format(new Date(from))} – ${shown.format(new Date(to))}`;
    expect([trigger().textContent, threshold().value, reads().at(-1)]).toEqual([text(brushed.from, brushed.to), "25", `from=${brushed.from}&to=${brushed.to}&threshold=25`]);
    await rendered.click(rendered.part("range-next"));
    expect([trigger().textContent, new URLSearchParams(search()).get("from")]).toEqual([text("2026-12-01T12:00:00Z", "2026-12-01T14:30:00Z"), "2026-12-01T12:00:00Z"]);
    await rendered.traverse(-1);
    expect([search(), trigger().textContent, threshold().value]).toEqual(["?threshold=30", "This week", "30"]);
  });

  it("writes a period of hours by its name, shown by it, and steps it into the two instants before", async () => {
    const last24Hours = { name: "last24Hours", label: "Last 24 hours", from: { period: "hour", offset: -23 }, to: { period: "hour", offset: 0 } };
    const presets = rangePresets({ items: [last24Hours, ...rangePresets().items], initialPins: ["last24Hours"] });
    rendered = await show("/", [controls({ fields: [rangeField("period", { presets, default: "last24Hours" }), input("threshold", "Threshold")] }), rows]);
    expect([trigger().textContent, reads()]).toEqual(["Last 24 hours", ["from=2026-12-01T11:00:00Z&to=2026-12-02T11:00:00Z&threshold=25"]]);
    await rendered.click(rendered.part("range-previous"));
    expect(decodeURIComponent(search())).toBe("?from=2026-11-30T11:00:00Z&to=2026-12-01T11:00:00Z");
    await rendered.click(trigger());
    await rendered.click(named("range-preset", "Last 24 hours"));
    expect([trigger().textContent, search()]).toEqual(["Last 24 hours", "?from=last24Hours&to=last24Hours"]);
  });

  it("shows what is wrong with a typed value and leaves the address and the rows as they are, another field's choice still written", async () => {
    rendered = await show("/?threshold=30");
    const before = reads();
    await rendered.enter(threshold(), "-4");
    await rendered.commit(threshold(), "blur");
    expect([search(), said("field-error").length, reads()]).toEqual(["?threshold=30", 1, before]);
    await rendered.click(rendered.part("range-next"));
    expect([new URLSearchParams(search()).get("threshold"), reads().at(-1)]).toEqual(["30", "from=2026-12-06T23:00:00Z&to=2026-12-13T23:00:00Z&threshold=30"]);
    expect(threshold().value).toBe("-4");
    await rendered.enter(threshold(), "4");
    await rendered.commit(threshold(), "blur");
    expect([new URLSearchParams(search()).get("threshold"), said("field-error")]).toEqual(["4", []]);
  });

  it("writes nothing for a range typed to start after it ends, and keeps an emptied end open", async () => {
    rendered = await show("/?from=2026-12-01T23%3A00%3A00Z&to=2026-12-03T23%3A00%3A00Z");
    await rendered.click(trigger());
    await rendered.enter(rendered.part("date-range-from"), "2026-12-24");
    expect([new URLSearchParams(search()).get("from"), said("field-error")]).toEqual(["2026-12-01T23:00:00Z", ["Must not start after it ends"]]);
    await rendered.enter(rendered.part("date-range-from"), "");
    expect([search(), reads().at(-1), said("field-error")]).toEqual(["?from=&to=2026-12-03T23%3A00%3A00Z", "to=2026-12-03T23:00:00Z&threshold=25", []]);
  });

  it("says once what the address asks for in vain, leaves it there, and drops the word with a choice", async () => {
    rendered = await show(`/?from=sometime&to=sometime&threshold=${"x".repeat(70)}`);
    const ignored = (value: string) => `The address asks for “${value}”, which is not offered here. It is ignored.`;
    expect([trigger().textContent, threshold().value, said("field-warning")]).toEqual(["This week", "25", [ignored("sometime"), ignored(`${"x".repeat(60)}…`)]]);
    expect(rendered.parts("field-warning").map((each) => each.getAttribute("role"))).toEqual(["status", "status"]);
    expect(new URLSearchParams(search()).get("from")).toBe("sometime");
    await rendered.click(trigger());
    await rendered.click(named("range-preset", "This week"));
    expect([new URLSearchParams(search()).get("from"), said("field-warning")]).toEqual(["thisWeek", [ignored(`${"x".repeat(60)}…`)]]);
    await rendered.click(rendered.part("form-reset"));
    expect([search(), said("field-warning"), rendered.parts("form-reset")]).toEqual(["", [], []]);
  });

  it("takes no range from the address its field would refuse, and writes none", async () => {
    const bounded = controls({ fields: [rangeField("period", { presets: rangePresets({ default: "thisWeek" }), maximumLength: { unit: "week", count: 1 } }), input("threshold", "Threshold")] });
    const thisWeek = "from=2026-11-29T23:00:00Z&to=2026-12-06T23:00:00Z&threshold=25";
    rendered = await show("/?from=thisMonth&to=thisMonth", [bounded, rows]);
    expect([trigger().textContent, said("field-warning"), reads()]).toEqual(["This week", ["The address asks for “thisMonth”, which is not offered here. It is ignored."], [thisWeek]]);
    await rendered.click(rendered.part("form-reset"));
    await rendered.click(trigger());
    await rendered.enter(rendered.part("date-range-from"), "2026-11-20");
    expect([search(), said("field-error"), reads()]).toEqual(["", ["Longer than the longest range allowed"], [thisWeek]]);
  });

  it("gives the focus to its first field where a reset takes the button away", async () => {
    rendered = await show("/?threshold=30");
    const reset = rendered.part("form-reset");
    reset.focus();
    await rendered.click(reset);
    expect([search(), rendered.parts("form-reset"), rendered.part("field").contains(document.activeElement)]).toEqual(["", [], true]);
  });

  it("clears a value and gives the focus to its control: empty where the form starts with one, left out where it does not", async () => {
    rendered = await show("/?region=north");
    const [clearPeriod, clearRegion] = rendered.parts("field-clear");
    expect([clearPeriod, clearRegion].map((each) => each!.getAttribute("aria-label"))).toEqual(["Clear Period", "Clear Region"]);
    await rendered.click(clearRegion!);
    expect([search(), document.activeElement]).toEqual(["", rendered.part("picker-trigger")]);
    await rendered.click(clearPeriod!);
    expect([search(), trigger().textContent, document.activeElement]).toEqual(["?from=&to=", "Any time", trigger()]);
  });

  it("names each control by its label, and offers no default of the viewer's own", async () => {
    rendered = await show("/?region=north");
    const nameOf = (element: HTMLElement) => (element.getAttribute("aria-labelledby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");
    expect(nameOf(trigger())).toBe("Period This week");
    expect((rendered.part("picker-trigger") as HTMLButtonElement).labels![0]!.textContent).toBe("Region");
    await rendered.click(trigger());
    await rendered.click(rendered.part("range-all-toggle"));
    expect([rendered.parts("range-make-default"), rendered.parts("range-pin").length > 0]).toEqual([[], true]);
  });
});

describe("options read from a route", () => {
  const choices = () => rendered!.requests.filter((each) => each.startsWith("GET /api/regions")).map((each) => decodeURIComponent(each.slice("GET ".length)));

  it("sends the search, the page's size and where it starts after the address's own parameters, and asks for no label", async () => {
    rendered = await show("/?region=atlantis&from=thisMonth", undefined, {
      "/api/regions": ({ url }: { url: URL }) => json(url.searchParams.has("search") ? { choices: [{ value: "south", name: "The south" }], next: null } : { choices: [{ value: "north", name: "The north" }], next: "2" }),
    });
    expect([said("picker-chosen"), choices()]).toEqual([["atlantis"], []]);
    await rendered.click(rendered.part("picker-trigger"));
    expect(choices()).toEqual(["/api/regions?from=thisMonth&limit=2"]);
    await rendered.enter(rendered.part("picker-search"), "so");
    await rendered.commit(rendered.part("picker-search"), "enter");
    expect(choices().at(-1)).toBe("/api/regions?from=thisMonth&search=so&limit=2");
    await rendered.click(named("picker-option", "The south"));
    expect([new URLSearchParams(search()).get("region"), said("picker-chosen")]).toEqual(["south", ["The south"]]);
  });

  it("reads past answers holding no choice, at most five in a row, then offers to read on", async () => {
    let page = 0;
    rendered = await show("/", undefined, { "/api/regions": () => json(++page < 8 ? { choices: [], next: String(page) } : { choices: [{ value: "north", name: "The north" }], next: null }) });
    await rendered.click(rendered.part("picker-trigger"));
    expect([choices().at(-1), choices().length, said("options-more"), rendered.parts("picker-empty")]).toEqual(["/api/regions?limit=2&cursor=5", 6, ["Load more"], []]);
    await rendered.click(rendered.part("options-more"));
    expect([said("picker-option"), rendered.parts("options-more")]).toEqual([["The north"], []]);
  });

  it("says why it offers nothing where the route fails", async () => {
    rendered = await show("/", undefined, { "/api/regions": () => json({ code: "ERR_ACME_DOWN", detail: "Down." }, 503) });
    await rendered.click(rendered.part("picker-trigger"));
    expect([said("error-code"), rendered.parts("picker-empty")]).toEqual([["ERR_ACME_DOWN"], []]);
  });
});
