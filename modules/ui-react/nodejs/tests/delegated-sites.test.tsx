// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failuresLogged } from "../src/browser/failure-log.js";
import { optionOf, type OptionSourceSpec } from "../src/browser/option-source.js";
import { boundTo, expressionOf, rootsOf } from "./delegated-support.js";
import { render, type Rendered } from "./harness.js";
import { address, call, component, defaultFailure, filtersNode, formNode, listColumn, listingNode, memoryState, mutationSpec, queryNode, reportSchema } from "./spec-nodes.js";

let rendered: Rendered | undefined;
const logged = vi.spyOn(console, "error");
/** What the renderer logged of failing expressions: React and the harness write to the console too. */
const entries = () => logged.mock.calls.map((call) => String(call[0])).filter((entry) => entry.startsWith("[telo ui]"));
beforeEach(() => logged.mockImplementation(() => undefined));
afterEach(async () => {
  await failuresLogged();
  rendered?.unmount();
  rendered = undefined;
  logged.mockReset();
});

const fails = expressionOf("1 / 0");
const holdsNothing = expressionOf("data.missing");
const show = (children: unknown[], more: Record<string, unknown> = {}) =>
  render({ path: "/", pages: { "/": { title: "Sites", children: children as never } }, ...more });
const visibleOf = (part: HTMLElement) => (part.closest("div") as HTMLElement).style.display !== "none";

describe("the outcomes of a delegated value at a site of a page", () => {
  it("does not draw content whose `visible` holds nothing or fails", async () => {
    rendered = await show([
      { type: "text", text: "Fails", visible: fails },
      { type: "text", text: "Nothing", visible: holdsNothing },
      { type: "text", text: "Holds", visible: { expression: "1 < 2" } },
    ]);
    expect(rendered.parts("text").map((text) => [text.textContent, visibleOf(text)])).toEqual([["Fails", false], ["Nothing", false], ["Holds", true]]);
  });

  it("draws a `value` holding nothing empty, and the quiet `value-error` part where it fails", async () => {
    rendered = await show([
      { type: "value", value: holdsNothing, labels: [] },
      { type: "value", value: fails, labels: [] },
    ]);
    expect(rendered.parts("value").map((value) => value.textContent)).toEqual([""]);
    const failed = rendered.part("value-error");
    expect([failed.textContent, failed.getAttribute("role")]).toEqual(["Unavailable", null]);
  });

  it("draws a `time` over a zone that fails as `value-error`, never in another zone, and in the delivered zone where the zone holds nothing", async () => {
    const time = { type: "time", value: { value: "2026-11-05T23:30:00Z" }, relative: false };
    rendered = await show([{ ...time, timeZone: fails }, { ...time, timeZone: holdsNothing }], { timeZone: "Asia/Tokyo" });
    expect(rendered.parts("value-error")).toHaveLength(1);
    expect(rendered.parts("time").map((each) => each.textContent)).toEqual([new Intl.DateTimeFormat(["en"], { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo" }).format(new Date("2026-11-05T23:30:00Z"))]);
  });

  it("formats a text whose value holds nothing as an absent value, and makes the whole text `value-error` where a value fails", async () => {
    const text = (values: Record<string, unknown>) => ({ type: "text", text: { message: ["Hello ", { placeholder: "who" }, "."], lang: "en", values } });
    rendered = await show([text({ who: holdsNothing }), text({ who: fails })]);
    expect(rendered.parts("text")).toHaveLength(1);
    expect(rendered.parts("value-error")).toHaveLength(1);
  });

  it("draws a `list` over rows holding nothing as an empty list, and `value-error` in place of the list where its rows fail", async () => {
    const list = (rows: unknown) => ({ type: "list", rows, columns: [listColumn("Name", { value: boundTo("row", "name"), labels: [] })], rowActionsDisplay: "auto" });
    rendered = await show([list(holdsNothing)]);
    expect([rendered.parts("list-empty").length, rendered.parts("value-error").length]).toEqual([1, 0]);
    rendered.unmount();
    rendered = await show([list(fails)]);
    expect([rendered.parts("list").length, rendered.parts("value-error").length]).toEqual([0, 1]);
  });

  it("draws a column cell holding nothing empty, and `value-error` in the cell of a value that fails", async () => {
    const rows = { value: [{ name: "Ada" }] };
    rendered = await show([
      {
        type: "list",
        rows,
        columns: [
          listColumn("Gone", { value: boundTo("row", "gone"), labels: [] }),
          listColumn("Broken", { value: expressionOf("row.name / 0"), labels: [] }),
        ],
        rowActionsDisplay: "auto",
      },
    ]);
    const cells = rendered.parts("table-cell");
    expect([cells[0].textContent, cells[1].querySelector('[data-telo-part="value-error"]') !== null]).toEqual(["", true]);
  });

  it("styles a row by the default where the rule's value holds nothing or fails", async () => {
    const styled = (by: unknown) => ({ type: "list", rows: { value: [{ a: 1 }] }, rowStyle: { by, cases: { x: "danger" }, default: "muted" }, columns: [], rowActionsDisplay: "auto" });
    rendered = await show([styled(holdsNothing), styled(fails)]);
    expect(rendered.parts("table-row").map((row) => row.getAttribute("data-style"))).toEqual(["muted", "muted"]);
  });

  it("replaces a component whose prop fails by `value-error`, and leaves a prop holding nothing absent", async () => {
    const loaded = vi.fn(async () => ({ Pill: (props: Record<string, unknown>) => <b data-telo-part="pill">{JSON.stringify(props)}</b> }));
    rendered = await show([component("Pill", { a: holdsNothing, b: { value: 1 } }), component("Pill", { a: fails })], { loadModule: loaded });
    expect(rendered.parts("value-error")).toHaveLength(1);
    expect(rendered.parts("pill").map((pill) => pill.textContent)).toEqual(['{"b":1}']);
  });
});

describe("an option or a relation's label and hint over a record", () => {
  const spec = (over: Record<string, unknown>): OptionSourceSpec =>
    ({ type: "collection", schema: { type: "object" }, value: { root: "row", path: ["id"] }, label: expressionOf("row.name"), basePath: "/api/x", filters: {}, pageSize: 5, ...over }) as never;
  const say = (key: string) => (key === "valueUnavailable" ? "Unavailable" : key);
  const roots = rootsOf();

  it("is the value's own text where the label holds nothing, and the text `valueUnavailable` where it fails", () => {
    expect(optionOf(spec({}), { id: 7 }, say, roots)?.label).toBe("7");
    expect(optionOf(spec({ label: fails }), { id: 7 }, say, roots)?.label).toBe("Unavailable");
  });

  it("has no hint where it holds nothing, and the text `valueUnavailable` where it fails", () => {
    expect(optionOf(spec({ hint: expressionOf("row.team") }), { id: 7 }, say, roots)?.hint).toBeUndefined();
    expect(optionOf(spec({ hint: fails }), { id: 7 }, say, roots)?.hint).toBe("Unavailable");
  });
});

describe("a query's request", () => {
  const send = (query: Record<string, unknown>) => show([queryNode({}, query)], { answers: { "/api/account": () => new Response("{}", { headers: { "content-type": "application/json" } }) } });

  it("is not sent where its address fails, and draws the unresolved address as its failure", async () => {
    rendered = await send({ url: address("/api/account/{id}", { id: fails }) });
    expect(rendered.requests.filter((request) => request.includes("/api/account"))).toEqual([]);
    expect(rendered.parts("value").map((each) => each.textContent)).toContain("ERR_UI_ADDRESS_UNRESOLVED");
  });

  it("is not sent where a leaf of its body fails, and draws `ERR_UI_REQUEST_FAILED`", async () => {
    rendered = await send({ method: "POST", input: { body: { map: { total: fails } } } });
    expect(rendered.requests.filter((request) => request.includes("/api/account"))).toEqual([]);
    expect(rendered.parts("value").map((each) => each.textContent)).toContain("ERR_UI_REQUEST_FAILED");
  });
});

describe("a listing's filter", () => {
  it("reads nothing, silently, where it holds nothing, and draws `ERR_UI_ADDRESS_UNRESOLVED` where it fails", async () => {
    rendered = await show([listingNode({ filters: { status: holdsNothing } })]);
    expect([rendered.requests.filter((request) => request.startsWith("GET /api/todos")), rendered.parts("error")]).toEqual([[], []]);
    rendered.unmount();
    rendered = await show([listingNode({ filters: { status: fails } })]);
    expect(rendered.part("error-code").textContent).toBe("ERR_UI_ADDRESS_UNRESOLVED");
  });
});

describe("a filter bar's relation", () => {
  it("reads nothing and draws `ERR_UI_ADDRESS_UNRESOLVED` naming the property where a filter of its option source fails", async () => {
    const authors = {
      type: "collection",
      schema: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } } },
      value: { root: "row", path: ["id"] },
      label: boundTo("row", "name"),
      basePath: "/api/authors",
      filters: { team: fails },
      pageSize: 2,
    };
    const posts = listingNode({ schema: { type: "object", properties: { id: { type: "integer" }, authorId: { type: "integer", title: "Author" } } }, basePath: "/api/posts" });
    const field = { property: "authorId", operator: "eq", label: "Author", labels: [], schema: { type: "integer" }, pinned: false, control: "auto", values: "all", options: authors };
    rendered = await show([filtersNode(posts as never, { basePath: "/api/posts", fields: [field], state: { address: false, store: { type: "memory" }, fields: ["authorId"] } })], {
      collections: { "/api/posts": [], "/api/authors": [{ id: 1, name: "Ada" }] },
    });
    expect(rendered.part("error-code").textContent).toBe("ERR_UI_ADDRESS_UNRESOLVED");
    expect(rendered.part("error-message").textContent).toContain("'team'");
    expect(rendered.requests.filter((request) => request.startsWith("GET /api/authors"))).toEqual([]);
  });
});

describe("a call's inputs", () => {
  const rowAction = (inputs: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    listingNode({ rowActions: [call("/api/todos/archive", "Archive", { type: "object", properties: { id: { type: "integer" } } }, { inputs, ...more })], create: null, edit: null, delete: false });

  it("sends nothing where an input fails, and draws the call's failure tree with `ERR_UI_MUTATION_INPUT_INVALID` and `<input>: Unavailable`", async () => {
    rendered = await show([rowAction({ id: fails })], { collections: { "/api/todos": [{ id: 1, text: "Write" }] } });
    await rendered.click(rendered.part("row-action"));
    expect(rendered.sent).toEqual([]);
    expect([...rendered.part("mutation-failure").querySelectorAll('[data-telo-part="value"]')].map((each) => each.textContent)).toEqual(["ERR_UI_MUTATION_INPUT_INVALID", "id: Unavailable"]);
  });

  it("shows `error.code` and `<input>: Unavailable` in the confirmation, and sends nothing, where an input fails after a press that asks first", async () => {
    rendered = await show([rowAction({ id: fails }, { confirm: "Archive this task?" })], { collections: { "/api/todos": [{ id: 1, text: "Write" }] } });
    await rendered.click(rendered.part("row-action"));
    const dialog = rendered.part("surface");
    await rendered.click(dialog.querySelector('[data-telo-part="submit"]')!);
    expect(rendered.sent).toEqual([]);
    const shown = (part: string) => dialog.querySelector(`[data-telo-part="${part}"]`)?.textContent;
    expect([shown("error-code"), shown("error-message")]).toEqual(["ERR_UI_MUTATION_INPUT_INVALID", "id: Unavailable"]);
  });

  it("leaves an input holding nothing out of the record sent", async () => {
    rendered = await show([rowAction({ id: boundTo("row", "id"), note: holdsNothing })], { collections: { "/api/todos": [{ id: 1, text: "Write" }] } });
    rendered.answer("/api/todos/archive", () => new Response(null, { status: 204 }));
    await rendered.click(rendered.part("row-action"));
    expect(rendered.sent.map((each) => each.body)).toEqual([{ id: 1 }]);
  });
});

describe("a form's expressions", () => {
  it("draws the finding of a write input that fails as a `form-error`, and sends nothing", async () => {
    const node = formNode("/unused", {
      id: "Test/report",
      schema: { type: "object", properties: reportSchema.properties },
      record: null,
      fields: [{ type: "input", property: "month", label: "Month", control: "auto" }],
      state: memoryState(["month"]),
      onSubmit: { mutation: mutationSpec("/api/reports", reportSchema), inputs: { month: fails }, label: "Generate", failure: defaultFailure },
    });
    rendered = await show([node]);
    await rendered.enter(rendered.part("input"), "2026-09");
    await rendered.click(rendered.part("submit"));
    expect(rendered.sent).toEqual([]);
    expect(rendered.part("form-error").textContent).toBe("month: Unavailable");
  });

  it("is replaced by its `error` part where its initial values fail", async () => {
    rendered = await show([formNode("/api/todos", { initialValues: fails })]);
    expect([rendered.parts("form").length, rendered.part("error-code").textContent]).toEqual([0, "ERR_UI_NODE_INVALID"]);
  });

  it("sends nothing where its record key holds nothing or fails, and draws the unresolved error", async () => {
    for (const key of [holdsNothing, fails]) {
      rendered = await show([formNode("/api/todos", { record: { basePath: "/api/todos", key, answer: {} } })]);
      expect(rendered.part("error-code").textContent).toBe("ERR_UI_ADDRESS_UNRESOLVED");
      rendered.unmount();
    }
  });
});

describe("a failing expression's log", () => {
  it("is one entry for an expression written in two places, naming both, and the page around it still renders", async () => {
    const locations = [
      { expression: "1 / 0", location: { module: "Shop", file: "pages/home.yaml", line: 4, column: 7 } },
      { expression: "1 / 0", location: { module: "Shop", file: "pages/home.yaml", line: 9, column: 3 } },
    ];
    const json = () => new Response(JSON.stringify({ locations }), { headers: { "content-type": "application/json" } });
    rendered = await show([{ type: "value", value: fails, labels: [] }, { type: "value", value: fails, labels: [] }, { type: "text", text: "Still here" }], { answers: { "/_telo/ui/page/locations": json } });
    await failuresLogged();
    expect(entries()).toHaveLength(1);
    const entry = entries()[0];
    expect(entry).toContain('"1 / 0"');
    expect(entry).toContain("pages/home.yaml:4:7");
    expect(entry).toContain("pages/home.yaml:9:3");
    expect(rendered.parts("text").map((text) => text.textContent)).toContain("Still here");
  });

  it("is still one entry with the expression and message where the locations resource fails, saying the place is unavailable", async () => {
    rendered = await show([{ type: "value", value: fails, labels: [] }], { answers: { "/_telo/ui/page/locations": () => new Response(null, { status: 500 }) } });
    await failuresLogged();
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatch(/"1 \/ 0".*\n.*unavailable/i);
  });
});
