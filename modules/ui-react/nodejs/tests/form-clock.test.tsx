// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { setClockSource } from "../src/browser/ambient-roots.js";
import { forgetServerClock } from "../src/browser/server-clock.js";
import { boundTo } from "./delegated-support.js";
import { render, type Rendered } from "./harness.js";
import { address, buttonOf, call, defaultFailure, formNode, listingNode, memoryState, mutationSpec, navigateTo, queryNode, rangeField, rangePresets } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  forgetServerClock();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const at = (time: string) => setClockSource(() => Date.parse(time));
/** What `reloadOn: [focus]` reads again for. */
const focus = async () => {
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await rendered!.settle();
};

const schema = {
  type: "object",
  properties: {
    period: { type: "object", properties: { from: { type: "string", format: "date-time" }, to: { type: "string", format: "date-time" } } },
    note: { type: "string" },
  },
};
const last60Minutes = { name: "last60Minutes", label: "Last 60 minutes", from: { period: "minute", offset: -59 }, to: { period: "minute", offset: 0 } };
const presets = rangePresets({ items: [last60Minutes, ...rangePresets().items], default: "last60Minutes" });
const note = { type: "input", property: "note", label: "Note", description: null, labels: [], control: "auto" };
const watch = (overrides: Record<string, unknown> = {}) =>
  formNode("/unused", { id: "Test/watch", schema, record: null, afterSubmit: "keep", state: memoryState([]), fields: [rangeField("period", { presets }), note], ...overrides });
const period = (root: string) => ({ from: boundTo(root, "period", "from"), to: boundTo(root, "period", "to") });
const values = { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, note: { type: "string" } } };
const write = (path: string, more: Record<string, unknown> = {}) => ({ mutation: mutationSpec(path, values, { method: "PUT" }), inputs: { ...period("values"), note: boundTo("values", "note") }, failure: defaultFailure, ...more });

const rows = queryNode(
  { content: [{ type: "value", value: boundTo("form", "period", "from"), present: { type: "string" } }], loading: [], failure: [{ type: "text", text: "Refused" }] },
  { id: "rows", form: "Test/watch", schema: { type: "object" }, url: address("/api/rows", {}, period("form")), reloadOn: ["focus"] },
);
const show = (path: string, children: unknown[], answers: Record<string, unknown> = {}) =>
  render({ path, timeZoneChoice: "UTC", answers: { "/api/rows": () => json({}), "/api/watches": () => json({}), ...answers }, pages: { "/": { title: "Home", children }, "/other": { title: "Other", children: [] } } } as never);
const asked = (path: string) => rendered!.requests.filter((each) => each.startsWith(`GET ${path}`)).map((each) => decodeURIComponent(each.split("?")[1]!));
const drawn = () => [rendered!.part("query").dataset.state, ...rendered!.parts("value").map((each) => each.textContent)];
const sent = () => rendered!.sent.map(({ request, body }) => [request, body]);
const between = (from: string, to: string) => `from=2026-12-02T${from}:00Z&to=2026-12-02T${to}:00Z`;

describe("a period a form holds by its name", () => {
  it("is asked for as it is at each read, which is the same question: its rows stay through a read in vain, and nothing counts as edited", async () => {
    at("2026-12-02T10:00:30Z");
    let status = 200;
    rendered = await show("/?from=last60Minutes&to=last60Minutes", [watch({ parameters: { period: { from: "from", to: "to" } } }), rows], { "/api/rows": () => json({}, status) });
    const typed = rendered.part("input") as HTMLInputElement;
    await rendered.enter(typed, "half a w");
    at("2026-12-02T10:20:30Z");
    await focus();
    expect(asked("/api/rows")).toEqual([between("09:01", "10:01"), between("09:21", "10:21")]);
    expect(drawn()).toEqual(["idle", "2026-12-02T09:21:00Z"]);
    status = 503;
    at("2026-12-02T10:21:30Z");
    await focus();
    expect(asked("/api/rows").at(-1)).toBe(between("09:22", "10:22"));
    // The rows that stay are those of the period they were asked for.
    expect(drawn()).toEqual(["stale", "2026-12-02T09:21:00Z"]);
    expect([typed.value, rendered.part("input") === typed, rendered.part("range-trigger").textContent, window.location.search]).toEqual(["half a w", true, "Last 60 minutes", "?from=last60Minutes&to=last60Minutes"]);
  });

  it("is today's after midnight, where it is one of days", async () => {
    at("2026-12-02T23:50:00Z");
    rendered = await show("/", [watch({ fields: [rangeField("period", { presets, default: "today" }), note] }), rows]);
    at("2026-12-03T00:10:00Z");
    await focus();
    expect(asked("/api/rows")).toEqual(["from=2026-12-02T00:00:00Z&to=2026-12-03T00:00:00Z", "from=2026-12-03T00:00:00Z&to=2026-12-04T00:00:00Z"]);
  });

  it("filters a listing as it is when the listing reads again", async () => {
    at("2026-12-02T10:00:30Z");
    const refresh = buttonOf(call("/api/refresh", "Refresh", { type: "object" }, { invalidates: [address("/api/todos")] }));
    const listing = listingNode({ form: "Test/watch", filters: period("form") });
    rendered = await render({ path: "/", timeZoneChoice: "UTC", collections: { "/api/todos": [{ id: 1, text: "Buy milk" }] }, pages: { "/": { title: "Home", children: [watch(), listing, refresh] } }, answers: { "/api/refresh": () => new Response(null, { status: 204 }) } } as never);
    at("2026-12-02T10:20:30Z");
    await rendered.click(rendered.part("button"));
    await rendered.settle();
    const windows = asked("/api/todos").map((each) => new URLSearchParams(each)).map((each) => [each.get("from"), each.get("to")]);
    expect(windows).toEqual([["2026-12-02T09:01:00Z", "2026-12-02T10:01:00Z"], ["2026-12-02T09:21:00Z", "2026-12-02T10:21:00Z"]]);
  });

  it("is sent as it is when the form is submitted, or saved for a change of another field", async () => {
    at("2026-12-02T10:00:30Z");
    const leave = { type: "link", text: "Leave", to: navigateTo(address("/other")), button: null };
    rendered = await show("/", [watch({ unsaved: "confirm", onSubmit: write("/api/watches", { label: "Send" }), autosave: write("/api/drafts", { debounce: 0 }) }), leave], { "/api/drafts": () => json({}) });
    at("2026-12-02T10:20:30Z");
    expect(rendered.part("form").dataset.dirty).toBeUndefined();
    await act(async () => rendered!.part("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await rendered.settle();
    expect(sent()).toEqual([["PUT /api/watches", { from: "2026-12-02T09:21:00Z", to: "2026-12-02T10:21:00Z" }]]);
    at("2026-12-02T10:30:30Z");
    const entry = rendered.part("input") as HTMLInputElement;
    await rendered.enter(entry, "north");
    await rendered.commit(entry, "enter");
    await rendered.settle();
    expect(sent()[1]).toEqual(["PUT /api/drafts", { from: "2026-12-02T09:31:00Z", to: "2026-12-02T10:31:00Z", note: "north" }]);
  });
});
