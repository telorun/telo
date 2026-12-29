// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadFixtureComponents, render, type Rendered } from "./harness.js";
import { boundTo } from "./delegated-support.js";
import { FakeIntersections } from "./intersections.js";
import { address, component, formNode, listingNode, memoryState, navigateTo, queryNode } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
  FakeIntersections.all = [];
  vi.useRealTimers();
});

const text = (label: string, extra: Record<string, unknown> = {}) => ({ type: "text", text: label, ...extra });
const cell = (content: Record<string, unknown>, columns = 12, compactColumns = 12) => ({ columns, compactColumns, content });
const grid = (...cells: ReturnType<typeof cell>[]) => ({ type: "grid", cells });
/** Each cell of the grid that is laid out: no wrapper between it and the grid hides it. */
const laidOut = (r: Rendered) => {
  const hidden = (element: HTMLElement | null): boolean => element !== null && element.dataset.teloPart !== "grid" && (element.style.display === "none" || hidden(element.parentElement));
  return r.parts("grid-cell").filter((each) => !hidden(each)).map((each) => each.textContent);
};

describe("a grid", () => {
  it("gives each cell the span in force at the viewport's width, in a surface drawn outside the application too", async () => {
    const surface = { type: "drawer", side: "end", size: "md", modal: true, dismiss: { escape: true, outside: true, closeButton: true } };
    const open = { type: "openPage", href: address("/detail"), surface };
    const spans = () => rendered!.parts("grid-cell").map((each) => each.dataset.columns);
    rendered = await render({
      path: "/",
      narrow: true,
      pages: {
        "/": { title: "Home", children: [{ type: "link", text: "Open", to: open }] as never },
        "/detail": { title: "Detail", children: [grid(cell(text("A"), 8, 6), cell(text("B"), 4, 6))] as never },
      },
    });
    await rendered.click(rendered.part("link"));
    expect([rendered.part("grid").closest('[data-telo-part="surface"]') !== null, spans()]).toEqual([true, ["6", "6"]]);
    await rendered.setNarrow(false);
    expect(spans()).toEqual(["8", "4"]);
  });

  it("lays out no cell whose content is hidden, by one condition or two stacked, and takes it back keeping what it drew", async () => {
    const unless = (name: string) => ({ expression: `!has(query.${name})` });
    const stacked = { type: "box", press: null, visible: unless("outer"), children: [text("C", { visible: unless("inner") })] };
    const toggle = (label: string, query: Record<string, unknown>) => ({ type: "link", text: label, to: navigateTo(address("/", {}, query)) });
    rendered = await render({
      path: "/",
      pages: {
        "/": {
          title: "Home",
          query: { one: { type: "string" }, outer: { type: "string" }, inner: { type: "string" } },
          children: [
            grid(cell(text("A")), cell(text("B", { visible: unless("one") })), cell(stacked)),
            toggle("Hide B", { one: { value: "1" } }),
            toggle("Hide C inside", { inner: { value: "1" } }),
            toggle("Hide C outside", { outer: { value: "1" } }),
            toggle("All", {}),
          ] as never,
        },
      },
    });
    const [hideB, hideInner, hideOuter, all] = rendered.parts("link");
    const cells = rendered.parts("grid-cell");
    const seen: (string | null)[][] = [laidOut(rendered)];
    for (const link of [hideB, hideInner, hideOuter, all]) {
      await rendered.click(link);
      seen.push(laidOut(rendered));
    }
    expect(seen).toEqual([["A", "B", "C"], ["A", "C"], ["A", "B"], ["A", "B"], ["A", "B", "C"]]);
    expect(rendered.parts("grid-cell")).toEqual(cells);
  });

  it("keeps the cell of what a changed answer still holds, whatever its place and width, and reads only what is new", async () => {
    const said = { type: "text", text: { text: "Waiting", context: null, lang: "en", computed: false }, fill: false };
    const reading = (id: string) => queryNode({ content: [said], loading: [], failure: [] }, { id: "queue", url: address(`/api/queue/${id}`), schema: { type: "object" } });
    const go = (label: string) => ({ type: "link", text: label, to: navigateTo(address("/", {}, { queue: { value: label } })) });
    const listed: Record<string, string[]> = { ord: ["orders", "records"], or: ["mail", "orders", "records"] };
    const answered = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    rendered = await render({
      path: "/?queue=or",
      answers: {
        "/api/view": ({ url }) => answered({ children: [{ ...grid(...listed[url.searchParams.get("queue")!]!.map((id, at) => cell(reading(id), at === 0 ? 12 : 6))), fill: false }] }),
        "/api/queue": () => answered({}),
      },
      pages: { "/": { title: "Home", query: { queue: { type: "string" } }, children: [{ type: "fragment", url: address("/api/view", {}, { queue: boundTo("query", "queue") }), fill: false }, go("ord")] as never } },
    });
    const reads = () => rendered!.requests.filter((each) => each.startsWith("GET /api/queue"));
    const cells = () => rendered!.parts("grid-cell");
    const [, orders, records] = cells();
    expect(reads()).toEqual(["GET /api/queue/mail", "GET /api/queue/orders", "GET /api/queue/records"]);
    await rendered.click(rendered.parts("link").at(-1)!);
    expect([cells(), cells().map((each) => each.dataset.columns), reads().length]).toEqual([[orders, records], ["12", "6"], 3]);
  });

  it("reads what a cell holds only while the cell is near the viewport, catching up once when it returns", async () => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersections;
    const reading = (id: string) => queryNode({ content: [text(id)] }, { id, url: address(`/api/${id}`, {}, { region: boundTo("query", "region") }), query: { region: { type: "string" } }, schema: { type: "object" } });
    const answered = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    const go = (region: string) => ({ type: "link", text: region, to: navigateTo(address("/", {}, { region: { value: region } })) });
    rendered = await render({
      path: "/",
      answers: { "/api/top": answered, "/api/below": answered },
      pages: { "/": { title: "Home", children: [go("North"), go("South"), grid(cell(reading("top")), cell(reading("below")))] as never } },
    });
    const reads = () => rendered!.requests.filter((each) => each.startsWith("GET /api/"));
    const [top, below] = rendered.parts("grid-cell");
    const [north, south] = rendered.parts("link").filter((each) => ["North", "South"].includes(each.textContent!));
    await FakeIntersections.show(top!, true, rendered);
    await FakeIntersections.show(below!, false, rendered);
    expect(reads()).toEqual(["GET /api/top"]);
    await FakeIntersections.show(below!, true, rendered);
    expect(reads()).toEqual(["GET /api/top", "GET /api/below"]);
    await FakeIntersections.show(below!, false, rendered);
    await rendered.click(north!);
    await rendered.click(south!);
    expect(reads().slice(2)).toEqual(["GET /api/top?region=North", "GET /api/top?region=South"]);
    await FakeIntersections.show(below!, true, rendered);
    expect(reads().slice(4)).toEqual(["GET /api/below?region=South"]);
  });
});

describe("what a grid cell holds, as the cell goes far from the viewport and comes near", () => {
  const account = () => queryNode({ content: [text("Signed in")] }, { schema: { type: "object" } });
  const tasks = (more: Record<string, unknown> = {}) =>
    listingNode({ basePath: "/api/tasks", schema: { type: "object", properties: { id: { type: "integer" }, text: { type: "string" } } }, rowStyle: undefined, create: null, edit: null, delete: false, columns: [{ header: "Task", value: boundTo("row", "text"), present: { type: "string" }, labels: [] }], ...more });
  /** A form whose one field offers what `/api/people` holds, which is nobody. */
  const owner = () => {
    const options = {
      type: "collection",
      schema: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } } },
      value: { root: "row", path: ["id"] },
      label: boundTo("row", "name"),
      basePath: "/api/people",
      filters: {},
      pageSize: 10,
    };
    return formNode("/unused", { schema: { type: "object", properties: { owner: { type: "integer" } } }, record: null, unsaved: "discard", state: memoryState([]), fields: [{ property: "owner", label: "Owner", description: null, labels: [], options, type: "choice", control: "options" }] });
  };

  /** The nodes, each in a cell of its own, and a button announcing a write at each of `announced`. */
  async function open(nodes: unknown[], announced: string[] = [], more: unknown[] = []) {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersections;
    rendered = await render({
      path: "/",
      loadModule: loadFixtureComponents,
      collections: { "/api/tasks": [{ id: 1, text: "Plan" }, { id: 2, text: "Ship" }], "/api/people": [], "/api/account": [] },
      answers: { "/api/account": () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }) },
      pages: {
        "/": {
          title: "Home",
          query: { hide: { type: "string" } },
          children: [...announced.map((path) => component("HostProbe", { basePath: { value: path } })), ...more, grid(...nodes.map((each) => cell(each as Record<string, unknown>)))] as never,
        },
      },
    });
    const page = rendered;
    const near = async (near: boolean) => {
      for (const each of page.parts("grid-cell")) await FakeIntersections.show(each, near, page);
    };
    let seen = 0;
    /** The paths read since the last look, in order of name. */
    const made = () => {
      const since = page.requests.slice(seen).filter((each) => /^GET \/api\//.test(each));
      seen = page.requests.length;
      return since.map((each) => each.slice("GET ".length).split("?")[0]).sort();
    };
    const announce = async () => {
      for (const button of page.container.querySelectorAll('[data-fixture="notify"]')) await page.click(button);
    };
    return { page, near, made, announce };
  }

  it("reads nothing again where nothing changed meanwhile, a source that answered nothing included", async () => {
    const { near, made } = await open([account(), tasks(), owner()]);
    await near(true);
    expect(made()).toEqual(["/api/account", "/api/people", "/api/tasks"]);
    await near(false);
    await near(true);
    expect(made()).toEqual([]);
  });

  it("reads once, as it comes near, what was announced while it was far", async () => {
    const { near, made, announce } = await open([account(), tasks(), owner()], ["/api/account", "/api/tasks", "/api/people"]);
    // Announced before the first read, which is still the only one.
    await near(false);
    await announce();
    expect(made()).toEqual([]);
    await near(true);
    expect(made()).toEqual(["/api/account", "/api/people", "/api/tasks"]);
    await near(false);
    await announce();
    await announce();
    expect(made()).toEqual([]);
    await near(true);
    expect(made()).toEqual(["/api/account", "/api/people", "/api/tasks"]);
  });

  it("reads once, as it comes near, what was hidden and shown again while it was far", async () => {
    const toggle = (label: string, query: Record<string, unknown>) => ({ type: "link", text: label, to: navigateTo(address("/", {}, query)) });
    const hidden = { expression: "!has(query.hide)" };
    const { page, near, made } = await open([{ ...account(), visible: hidden }, { ...tasks(), visible: hidden }], [], [toggle("Hide", { hide: { value: "1" } }), toggle("Show", {})]);
    await near(true);
    made();
    await near(false);
    const [hide, show] = page.parts("link");
    await page.click(hide!);
    await page.click(show!);
    expect(made()).toEqual([]);
    await near(true);
    expect(made()).toEqual(["/api/account", "/api/tasks"]);
  });

  const board = (more: Record<string, unknown> = {}) =>
    tasks({ columns: undefined, layout: { type: "board", content: { type: "value", value: boundTo("row", "text"), present: { type: "string" } }, reads: { groups: { property: "text", values: "present", labels: [] } } }, ...more });
  const columnsAndCards = (page: Rendered) => [page.parts("board-column").length, page.parts("board-card").length];

  it("keeps the columns and cards of a board grouped by present values through a change announced while it is far", async () => {
    const { page, near, made, announce } = await open([board()], ["/api/tasks"]);
    await near(true);
    made();
    await near(false);
    await announce();
    expect([columnsAndCards(page), made()]).toEqual([[2, 2], []]);
    await near(true);
    expect([columnsAndCards(page), made()]).toEqual([[2, 2], ["/api/tasks", "/api/tasks", "/api/tasks"]]);
  });

  it("keeps the element of each card of such a board through a reload on its timer", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { page, near, made } = await open([board({ reloadEvery: 5000 })]);
    await near(true);
    const card = page.part("board-card");
    made();
    await act(async () => void vi.advanceTimersByTime(5000));
    await page.settle();
    expect(made()).toEqual(["/api/tasks", "/api/tasks", "/api/tasks"]);
    expect(page.part("board-card")).toBe(card);
  });

  it("reads the values of such a board again as it comes near, though a further page of them was asked for while far", async () => {
    const { page, near, announce } = await open([board({ pageSize: 1 })], ["/api/tasks"]);
    await near(true);
    await near(false);
    await announce();
    await page.click(page.part("load-more"));
    // The new column reads nothing while far.
    expect(columnsAndCards(page)).toEqual([2, 1]);
    await near(true);
    // The first page of values again, which holds one.
    expect(columnsAndCards(page)).toEqual([1, 1]);
  });

  it("reads once as it comes near where a `reloadEvery` interval passed while it was far, and not before one has", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const timed = account();
    const { page, near, made } = await open([{ ...timed, query: { ...(timed.query as object), reloadEvery: 5000 } }, tasks({ reloadEvery: 5000 })]);
    const passes = async (ms: number) => {
      await act(async () => void vi.advanceTimersByTime(ms));
      await page.settle();
    };
    await near(true);
    made();
    await near(false);
    await passes(4000);
    await near(true);
    expect(made()).toEqual([]);
    await near(false);
    await passes(11_000);
    expect(made()).toEqual([]);
    await near(true);
    expect(made()).toEqual(["/api/account", "/api/tasks"]);
  });
});
