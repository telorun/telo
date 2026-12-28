// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadFixtureComponents, render, type Rendered } from "./harness.js";
import { address, call, defaultFailure, formNode, listColumn, listingNode, memoryState, mutationSpec, pressOpening, queryNode, reportSchema, todoColumns, todos } from "./spec-nodes.js";
import { boundTo, expressionOf, rule } from "./delegated-support.js";
import { wireText } from "./ui-texts.js";

const seen = vi.hoisted(() => ({
  cells: [] as unknown[],
  reasons: [] as (string | null)[],
  listings: 0,
  fields: 0,
  markdown: 0,
  layouts: [] as Record<string, any>[],
}));

// Every component a place draws, counted each time it renders.
vi.mock("../src/browser/value-cell.js", async (original) => {
  const real = await original<typeof import("../src/browser/value-cell.js")>();
  return { ...real, Presented: (props: any) => (seen.cells.push(props.value), createElement(real.Presented, props)) };
});
vi.mock("../src/browser/reasoned.js", async (original) => {
  const real = await original<typeof import("../src/browser/reasoned.js")>();
  return { ...real, Reasoned: (props: any) => (seen.reasons.push(props.reason), createElement(real.Reasoned, props)) };
});
vi.mock("../src/browser/listing-engine.js", async (original) => {
  const real = await original<typeof import("../src/browser/listing-engine.js")>();
  return { ...real, useListingReads: (...given: Parameters<typeof real.useListingReads>) => (seen.listings++, real.useListingReads(...given)) };
});
vi.mock("../src/browser/record-fields.js", async (original) => {
  const real = await original<typeof import("../src/browser/record-fields.js")>();
  return { ...real, Fields: (props: any) => (seen.fields++, createElement(real.Fields, props)) };
});
vi.mock("../src/browser/markdown/markdown-view.js", async (original) => {
  const real = await original<typeof import("../src/browser/markdown/markdown-view.js")>();
  return { ...real, default: (props: any) => (seen.markdown++, createElement(real.default, props)) };
});

let rendered: Rendered | undefined;

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] }));
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.useRealTimers();
});

const START = "2026-11-06T10:00:00Z";
const AT_4 = "2026-11-06T10:00:04Z";
const at = (instant: string) => vi.setSystemTime(new Date(instant));
/** Past the animation frame the tick that ends `ms` is drawn in. */
const pass = async (r: Rendered, ms: number) => {
  await act(async () => vi.advanceTimersByTime(ms + 50));
  await r.settle();
};
/** `count` ticks, each drawn on its own. */
const ticks = async (r: Rendered, count: number) => {
  for (let tick = 0; tick < count; tick++) await pass(r, 1_000);
};
/** Forget what has been drawn so far. */
const forget = () => {
  seen.cells.length = 0;
  seen.reasons.length = 0;
  seen.layouts.length = 0;
  seen.listings = seen.fields = seen.markdown = 0;
};
const show = (children: unknown[], more: Record<string, unknown> = {}) =>
  render({ path: "/", timeZone: "UTC", required: ["text"], collections: { "/api/todos": todos }, pages: { "/": { title: "Clock", children: children as never } }, ...more } as never);

const column = (header: string, value: ReturnType<typeof expressionOf>, type = "string") => listColumn(header, { value, present: { type }, labels: [] });
const row = (...path: string[]) => boundTo("row", ...path);
const archiveSchema = { type: "object", properties: { id: { type: "integer" } } };
const holdsUntil = (instant: string) => expressionOf(`clock.now < timestamp("${instant}")`);
const holdsFrom = (instant: string) => expressionOf(`clock.now >= timestamp("${instant}")`);

describe("a place reading the page's clock", () => {
  it("is a cell of a list, which no tick draws again until its own outcomes change", async () => {
    at(START);
    const rows = Array.from({ length: 500 }, (_, index) => ({ name: `Row ${index}`, due: "2000-01-01", at: index === 7 ? AT_4 : "2099-01-01T00:00:00Z" }));
    rendered = await show([
      {
        type: "list",
        rows: { value: rows },
        rowActionsDisplay: "auto",
        columns: [
          column("Name", row("name")),
          column("Today", expressionOf("dateIn(clock.now, locale.timeZone) > row.due"), "boolean"),
          column("Ahead", expressionOf("timestamp(row.at) > clock.now"), "boolean"),
        ],
      },
    ]);
    forget();
    await ticks(rendered, 3);
    expect(seen.cells).toEqual([]);
    await ticks(rendered, 1);
    // The one instant that passed: row 7's.
    expect(seen.cells).toEqual([false]);
    forget();
    await ticks(rendered, 6);
    expect(seen.cells).toEqual([]);
  });

  it("keeps the answer drawn over a list's computed rows through every tick", async () => {
    at(START);
    const mark = call("/api/mark", "Mark", archiveSchema, { inputs: {}, result: { type: "text", text: "Marked" }, enabled: [rule(holdsUntil("2099-01-01T00:00:00Z"), "Wait.")] });
    rendered = await show(
      [{ type: "list", rows: expressionOf("[{'name': 'a'}, {'name': 'b'}].map(each, each)"), rowActionsDisplay: "inline", columns: [column("Name", row("name"))], rowActions: [mark] }],
      { answers: { "/api/mark": () => new Response(null, { status: 204 }) } },
    );
    await rendered.click(rendered.parts("row-action")[0]);
    expect(rendered.parts("mutation-result")).toHaveLength(1);
    await ticks(rendered, 10);
    expect(rendered.parts("mutation-result")).toHaveLength(1);
  });

  it("keeps the answer drawn over a markdown annotation through every tick", async () => {
    at(START);
    const mark = call("/api/mark", "Mark", archiveSchema, { inputs: {}, result: { type: "text", text: "Marked" }, enabled: [rule(holdsUntil("2099-01-01T00:00:00Z"), "Wait.")] });
    rendered = await show(
      [{ type: "markdown", value: { value: "# Plan\n\n- one\n- two\n" }, annotations: { rows: expressionOf("[{'line': 3}].map(each, each)"), line: row("line"), action: mark } }],
      { answers: { "/api/mark": () => new Response(null, { status: 204 }) } },
    );
    await vi.waitFor(() => expect(rendered!.part("markdown").getAttribute("data-state")).toBe("idle"), { timeout: 10_000 });
    await rendered.click(rendered.part("row-action"));
    expect(rendered.parts("mutation-result")).toHaveLength(1);
    await ticks(rendered, 10);
    expect(rendered.parts("mutation-result")).toHaveLength(1);
  });

  it("parses a markdown text again only when an annotation's count comes to something else", async () => {
    at(START);
    const mark = call("/api/mark", "Mark", archiveSchema, { inputs: {} });
    rendered = await show([
      {
        type: "markdown",
        value: { value: "# Plan\n\n- one\n- two\n" },
        annotations: { rows: { value: [{ line: 3 }] }, line: row("line"), count: expressionOf(`clock.now >= timestamp("${AT_4}") ? 2 : 1`), action: mark },
      },
    ]);
    await vi.waitFor(() => expect(rendered!.part("markdown").getAttribute("data-state")).toBe("idle"), { timeout: 10_000 });
    forget();
    await ticks(rendered, 3);
    expect([seen.markdown, rendered.part("badge").textContent]).toEqual([0, "1"]);
    await ticks(rendered, 1);
    expect([seen.markdown, rendered.part("badge").textContent]).toEqual([1, "2"]);
  });
});

describe("a listing's places", () => {
  const archive = (rule_: unknown) => call("/api/todos/archive", "Archive", archiveSchema, { inputs: { id: row("id") }, enabled: [rule_] });
  const rowRule = (condition: ReturnType<typeof expressionOf>) => rule(condition, "Not yet.");

  it("draws neither the listing nor its rows on a tick, and the one button whose rule flips once", async () => {
    at(START);
    const flipping = archive(rowRule(expressionOf(`row.id != 1 || clock.now >= timestamp("${AT_4}")`)));
    rendered = await show([listingNode({ rowActions: [flipping], rowActionsDisplay: "inline", columns: todoColumns.slice(0, 3), create: null, edit: null, delete: false })]);
    const [first] = rendered.parts("row-action");
    expect(first.getAttribute("aria-disabled")).toBe("true");
    forget();
    await ticks(rendered, 3);
    expect([seen.listings, seen.cells, seen.reasons]).toEqual([0, [], []]);
    await ticks(rendered, 1);
    expect([seen.listings, seen.cells, seen.reasons]).toEqual([0, [], [null]]);
    expect(first.getAttribute("aria-disabled")).toBeNull();
    forget();
    await ticks(rendered, 6);
    expect([seen.listings, seen.cells, seen.reasons]).toEqual([0, [], []]);
  });

  it("disables an entry of an open row menu in place, keeping the focus on it", async () => {
    at(START);
    const expiring = archive(rowRule(expressionOf(`row.id != 1 || clock.now < timestamp("${AT_4}")`)));
    rendered = await show([listingNode({ rowActions: [expiring], rowActionsDisplay: "menu", columns: todoColumns.slice(0, 3), create: null, edit: null, delete: false })]);
    await rendered.click(rendered.parts("row-menu")[0]);
    await pass(rendered, 0);
    const [entry] = rendered.parts("menu-item");
    act(() => entry.focus());
    expect([entry.getAttribute("aria-disabled"), document.activeElement === entry]).toEqual([null, true]);
    forget();
    await pass(rendered, 4_000);
    expect([rendered.parts("menu-item")[0] === entry, entry.getAttribute("aria-disabled"), document.activeElement === entry, seen.listings]).toEqual([true, "true", true, 0]);
  });

  it("changes a row's style on the tick its `rowStyle` reads", async () => {
    at(START);
    rendered = await show([listingNode({ columns: todoColumns.slice(0, 2), rowStyle: { by: holdsFrom(AT_4), cases: { true: "muted" } } })]);
    const [first] = rendered.parts("table-row");
    expect(first.getAttribute("data-style")).toBeNull();
    await pass(rendered, 4_000);
    expect(first.getAttribute("data-style")).toBe("muted");
  });

  it("requests again a filter reading the day only when the day changes", async () => {
    at("2026-11-06T23:59:55Z");
    rendered = await show([listingNode({ columns: todoColumns.slice(0, 2), filters: { text: expressionOf("dateIn(clock.now, locale.timeZone)") } })]);
    const asked = () => rendered!.requests.filter((request) => request.startsWith("GET /api/todos"));
    const before = asked().length;
    expect(asked().at(-1)).toContain("text=2026-11-06");
    await pass(rendered, 4_000);
    expect(asked()).toHaveLength(before);
    await pass(rendered, 2_000);
    expect(asked()).toHaveLength(before + 1);
    expect(asked().at(-1)).toContain("text=2026-11-07");
  });
});

describe("a query's request", () => {
  const day = expressionOf("dateIn(clock.now, locale.timeZone)");
  const reply = () => new Response("{}", { headers: { "content-type": "application/json" } });

  it.each([
    ["address", { url: address("/api/day", {}, { day }) }],
    ["body", { method: "POST", input: { body: { map: { day } } } }],
  ])("is sent again when its %s reads the day and the day changes, and in between is not", async (_place, query) => {
    at("2026-11-06T23:59:55Z");
    rendered = await show([queryNode({}, { url: address("/api/day"), ...query })], { answers: { "/api/day": reply } });
    const asked = () => rendered!.requests.filter((request) => request.includes("/api/day"));
    const before = asked().length;
    await pass(rendered, 4_000);
    expect(asked()).toHaveLength(before);
    await pass(rendered, 2_000);
    expect(asked()).toHaveLength(before + 1);
    await ticks(rendered, 5);
    expect(asked()).toHaveLength(before + 1);
  });
});

describe("a form's submit button", () => {
  it("is drawn again on the ticks that change its message and when its rule flips, and the form and its fields never are", async () => {
    at(START);
    const message = { ...wireText("Opens in {$left}."), values: { left: expressionOf(`string(timestamp("${AT_4}") - clock.now)`) } };
    const form = formNode("/unused", {
      id: "Test/report",
      schema: { type: "object", properties: reportSchema.properties },
      record: null,
      fields: Object.entries(reportSchema.properties).map(([property, { title }]) => ({ type: "input", property, label: title, control: "auto" })),
      state: memoryState(Object.keys(reportSchema.properties)),
      afterSubmit: "keep",
      onSubmit: {
        mutation: mutationSpec("/api/reports", reportSchema),
        inputs: {},
        label: "Generate",
        enabled: [{ condition: holdsFrom(AT_4), message }],
        failure: defaultFailure,
      },
    });
    rendered = await show([form]);
    const submit = rendered.part("submit");
    forget();
    await ticks(rendered, 3);
    expect(seen.reasons).toEqual(["Opens in 3s.", "Opens in 2s.", "Opens in 1s."]);
    await ticks(rendered, 7);
    expect([seen.reasons.at(-1), seen.fields, rendered.part("submit") === submit, submit.getAttribute("aria-disabled")]).toEqual([null, 0, true, null]);
  });
});

describe("a component layout", () => {
  const Strip = (props: Record<string, any>) => { seen.layouts.push(props); return null; };
  const strip = (props: Record<string, unknown>, more: Record<string, unknown> = {}) => ({
    type: "component",
    module: { digest: "c".repeat(64), name: "layouts.js" },
    export: "Strip",
    abi: "ui_react_layouts-2",
    external: ["react"],
    stylesheets: [],
    props,
    reads: {},
    ...more,
  });
  const layout = async (spec: Record<string, unknown>) => {
    const shown = await show([listingNode({ layout: spec, create: null, edit: null, delete: false })], { loadModule: async () => ({ Strip }) });
    await pass(shown, 0);
    return shown;
  };

  it("is called again only when a prop reading `clock` comes to something else, with the new value", async () => {
    at("2026-11-06T23:59:50Z");
    rendered = await layout(strip({ title: expressionOf("dateIn(clock.now, locale.timeZone)") }));
    expect(seen.layouts.at(-1)?.props).toEqual({ title: "2026-11-06" });
    forget();
    await ticks(rendered, 9);
    expect(seen.layouts.length).toBe(0);
    await ticks(rendered, 1);
    expect(seen.layouts.map((props) => props.props.title)).toEqual(["2026-11-07"]);
  });

  it("is given a record movable on the tick its move's `enabled` holds", async () => {
    at(START);
    const move = call("/api/todos/move", null, archiveSchema, { inputs: {}, enabled: [rule(holdsFrom(AT_4), "Not yet.")] });
    rendered = await layout(strip({ title: { value: "Tasks" } }, { move }));
    expect(seen.layouts.at(-1)?.records.map((record: any) => record.movable)).toEqual([false, false]);
    forget();
    await pass(rendered, 4_000);
    expect(seen.layouts.map((props) => props.records.map((record: any) => record.movable))).toEqual([[true, true]]);
  });
});

describe("what a tick changes beyond a row's cells", () => {
  const link = { type: "link", text: "Open", to: { type: "navigate", href: address("/") }, visible: holdsFrom(AT_4) };
  const marked = (r: Rendered, part: string) => r.parts(part).map((each) => each.getAttribute("data-selected"));

  it("draws an option's label again on the tick its `label` changes, from the records it kept, with no request", async () => {
    at(START);
    const people = [{ id: "p1", name: "Ada" }, { id: "p2", name: "Alan" }];
    const options = {
      type: "collection",
      schema: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } } },
      value: { root: "row", path: ["id"] },
      label: expressionOf(`clock.now >= timestamp("${AT_4}") ? row.name + " (late)" : row.name`),
      basePath: "/api/people",
      filters: {},
      pageSize: 10,
    };
    const schema = { type: "object", properties: { owners: { type: "array", title: "Owners", items: { type: "string" } } } };
    const field = { type: "choice", property: "owners", label: "Owners", control: "options", options };
    rendered = await show([formNode("/api/tasks", { schema, fields: [field], state: memoryState(["owners"]), afterSubmit: "keep", unsaved: "discard" })], { collections: { "/api/people": people } });
    const labels = () => rendered!.parts("option").map((option) => option.textContent);
    const requests = rendered.requests.length;
    expect(labels()).toEqual(["Ada", "Alan"]);
    forget();
    await ticks(rendered, 3);
    expect([labels(), seen.fields]).toEqual([["Ada", "Alan"], 0]);
    await ticks(rendered, 1);
    expect([labels(), seen.fields, rendered.requests.length]).toEqual([["Ada (late)", "Alan (late)"], 0, requests]);
  });

  it("draws a record's edit button label on the tick it changes, where the listing never draws again", async () => {
    at(START);
    const edit = { ...pressOpening("edit"), label: { ...wireText("{$when}"), values: { when: expressionOf(`clock.now >= timestamp("${AT_4}") ? "Late" : "Early"`) } } };
    for (const rowActionsDisplay of ["inline", "menu"]) {
      rendered = await show([listingNode({ columns: todoColumns.slice(0, 2), edit, create: null, delete: false, rowActionsDisplay })]);
      if (rowActionsDisplay === "menu") await rendered.click(rendered.parts("row-menu")[0]);
      const names = () => (rowActionsDisplay === "menu" ? rendered!.parts("menu-item").map((item) => item.textContent) : rendered!.parts("row-edit").map((button) => button.getAttribute("aria-label")));
      expect(names()[0]).toBe("Early");
      forget();
      await ticks(rendered, 3);
      expect([names()[0], seen.listings]).toEqual(["Early", 0]);
      await ticks(rendered, 1);
      expect([names()[0], seen.listings]).toEqual(["Late", 0]);
      rendered.unmount();
      at(START);
    }
  });

  it("marks a record selected on the tick a link its content draws comes to lead where the viewer is, in a table and in a list", async () => {
    at(START);
    const cell = { type: "stack", children: [link] };
    const plain = { create: null, edit: null, delete: false, rowStyle: undefined, pageSize: 5 };
    rendered = await show([listingNode({ ...plain, columns: [{ header: "Link", cell, labels: [] }] })]);
    expect(marked(rendered, "table-row").slice(1, 3)).toEqual([null, null]);
    await ticks(rendered, 4);
    expect(marked(rendered, "table-row").slice(1, 3)).toEqual(["true", "true"]);
    rendered.unmount();
    at(START);
    rendered = await show([listingNode({ ...plain, layout: { type: "list", content: cell, reads: {} } })]);
    expect(marked(rendered, "list-item")).toEqual([null, null, null, null, null]);
    await ticks(rendered, 4);
    expect(marked(rendered, "list-item")).toEqual(["true", "true", "true", "true", "true"]);
  });
});
