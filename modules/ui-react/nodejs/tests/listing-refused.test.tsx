// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { loadFixtureComponents, render, type Rendered } from "./harness.js";
import { call, component, listingNode, pressOpening, recordPages, todos } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const row = (...path: string[]) => boundTo("row", ...path);
const problem = (status: number, code: string) =>
  new Response(JSON.stringify({ type: "about:blank", title: "Refused", status, code, detail: "Refused." }), { status, headers: { "content-type": "application/problem+json" } });
const content = { type: "value", value: row("text"), present: { type: "string" } };
const table = (overrides: Record<string, unknown> = {}) => listingNode({ paging: "more", rowStyle: undefined, ...overrides });
const board = (groups: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
  listingNode({ rowStyle: undefined, create: null, edit: null, delete: false, layout: { type: "board", content, reads: { groups } }, ...overrides });
const statuses = { property: "status", values: "all", enum: ["open", "blocked", "done"], labels: [] };
const tasks = [
  { id: 1, text: "Plan", status: "open" },
  { id: 2, text: "Wait", status: "blocked" },
  { id: 3, text: "Ship", status: "done" },
];

type Refusal = (request: { method: string; url: URL }) => number | Promise<Response> | undefined;

/** A page of the nodes and a button announcing a change of the records; `refuse` says what the server answers instead of a record request. */
async function show(children: unknown[], rows: Record<string, unknown>[] = todos, first: Refusal = () => undefined, more: Record<string, Record<string, unknown>[]> = {}) {
  let refusal = first;
  const r = await render({
    path: "/start",
    loadModule: loadFixtureComponents,
    collections: { "/api/todos": rows, ...more },
    pages: { "/start": { title: "Start", children: [] }, "/": { title: "Todos", children: [...children, component("HostProbe", { basePath: { value: "/api/todos" } })] as never }, ...recordPages() },
  });
  rendered = r;
  const server = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), window.location.href);
    const answer = url.pathname.startsWith("/api/") ? refusal({ method: init?.method ?? "GET", url }) : undefined;
    if (answer === undefined) return server(input, init);
    r.requests.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    return typeof answer === "number" ? problem(answer, `ERR_${answer}`) : answer;
  }) as typeof fetch;
  // The records are first read once the server may refuse them.
  await r.click(document.querySelector('a[href="/"]') as HTMLElement);
  return {
    r,
    refuse: (next: Refusal) => {
      refusal = next;
    },
    reload: () => r.click(r.fixture("notify")),
  };
}

const reads = (status: number): Refusal => ({ method, url }) => (method === "GET" && url.search !== "" ? status : undefined);
/** The parts the viewer sees: none under something not displayed. */
const seen = (r: Rendered, part: string) => r.parts(part).filter((each) => each.closest('[style*="display: none"]') === null);
const texts = (r: Rendered, part: string) => seen(r, part).map((each) => each.querySelector('[data-telo-part="value"]')?.textContent);
const codes = (r: Rendered) => seen(r, "error-code").map((each) => each.textContent);
const names = (r: Rendered) => seen(r, "table-row").map((each) => each.children[0].textContent);
const lists = (r: Rendered) => r.requests.filter((request) => request.startsWith("GET /api/todos?"));

describe("records the viewer may no longer see", () => {
  it("go with their count and Load more, another failure does not bring them back, and an answer does", async () => {
    const { r, refuse, reload } = await show([table()]);
    await r.click(r.part("load-more"));
    const drawn = names(r);
    const listing = () => [names(r), seen(r, "pager-status").length, seen(r, "load-more").length, seen(r, "listing-empty").length, codes(r)];
    refuse(reads(403));
    await reload();
    expect(listing()).toEqual([[], 0, 0, 0, ["ERR_403"]]);
    expect(seen(r, "listing-create")).toHaveLength(1);
    refuse(reads(503));
    await reload();
    expect(listing()).toEqual([[], 0, 0, 0, ["ERR_503"]]);
    refuse(() => undefined);
    await reload();
    expect([drawn.length, listing()]).toEqual([4, [drawn, 1, 1, 0, []]]);
  });

  it("go when a further page is refused", async () => {
    const { r, refuse } = await show([table()]);
    refuse(reads(404));
    await r.click(r.part("load-more"));
    expect([names(r), codes(r)]).toEqual([[], ["ERR_404"]]);
  });

  it("are not drawn from a write that answers with one", async () => {
    const { r, refuse, reload } = await show([table()]);
    await r.click(r.parts("row-edit")[0]);
    await r.enter(r.part("input"), "Written meanwhile");
    refuse(reads(403));
    await reload();
    await r.click(r.part("submit"));
    expect(r.requests.some((request) => request === "PATCH /api/todos/1")).toBe(true);
    expect([names(r), codes(r)]).toEqual([[], ["ERR_403"]]);
  });

  it("return with what was typed under one, and with what its last action failed with", async () => {
    const archive = call("/api/archive", "Archive", { type: "object", properties: {} });
    const { r, refuse, reload } = await show([table({ edit: pressOpening("edit", { type: "inline" }), rowActions: [archive] })]);
    refuse(({ url }) => (url.pathname === "/api/archive" ? 409 : undefined));
    await r.click(r.parts("row-action")[1]);
    await r.click(r.parts("row-edit")[0]);
    await r.enter(r.part("input"), "Half typed");
    refuse(reads(401));
    await reload();
    expect([seen(r, "input"), seen(r, "mutation-failure"), codes(r)]).toEqual([[], [], ["ERR_401"]]);
    refuse(() => undefined);
    await reload();
    const typed = r.part("table-detail").querySelector('[data-telo-part="input"]') as HTMLInputElement;
    expect([typed.value, seen(r, "input").includes(typed), seen(r, "mutation-failure").length]).toEqual(["Half typed", true, 1]);
  });

  it("are read again from the first page, at most ten of those loaded, and Load more goes on from there", async () => {
    const many = Array.from({ length: 13 }, (_, index) => ({ id: index + 1, text: `Task ${index + 1}` }));
    const { r, refuse, reload } = await show([table({ pageSize: 1 })], many);
    for (let page = 1; page < 12; page++) await r.click(r.part("load-more"));
    refuse(reads(403));
    await reload();
    refuse(() => undefined);
    const before = lists(r).length;
    await reload();
    expect([lists(r).length - before, names(r).length, names(r).at(-1)]).toEqual([10, 10, "Task 10"]);
    await r.click(r.part("load-more"));
    expect(names(r).at(-1)).toBe("Task 11");
  });

  it("are read again from the first page where one page is shown at a time", async () => {
    const { r, refuse, reload } = await show([table({ paging: "pages" })]);
    await r.click(r.part("pager-next"));
    await r.click(r.part("pager-next"));
    refuse(reads(403));
    await reload();
    refuse(() => undefined);
    const before = lists(r).length;
    await reload();
    expect([lists(r).slice(before), r.part("pager-status").textContent]).toEqual([["GET /api/todos?limit=2"], "1–2 of 5"]);
  });
});

describe("a question asked about a record the viewer may no longer see", () => {
  const rename = call("/api/rename", "Rename", { type: "object", properties: { text: { type: "string" } } }, { inputs: { text: row("text") }, confirm: "Rename this task?" });
  const dialog = () => document.querySelector('[data-surface="confirmation"]');
  const confirming = () => dialog()!.querySelector('[data-telo-part="submit"]') as HTMLElement;

  it.each([
    ["row-delete", "a delete"],
    ["row-action", "an action"],
  ])("closes unsent (%s: %s)", async (part) => {
    const { r, refuse, reload } = await show([table({ rowActions: [rename] })]);
    await r.click(r.parts(part)[0]);
    expect(dialog()).not.toBeNull();
    refuse(reads(403));
    await reload();
    expect([dialog(), r.requests.filter((request) => !request.startsWith("GET "))]).toEqual([null, []]);
  });

  it.each([
    ["row-delete", "a delete"],
    ["row-action", "an action"],
  ])("stays once sent, to say what came of it (%s: %s)", async (part) => {
    const { r, refuse, reload } = await show([table({ rowActions: [rename] })]);
    let settle: (response: Response) => void = () => {};
    const outcome = new Promise<Response>((resolve) => {
      settle = resolve;
    });
    await r.click(r.parts(part)[0]);
    refuse((request) => (request.method === "GET" ? reads(403)(request) : outcome));
    await r.click(confirming());
    await reload();
    expect([names(r), dialog() === null]).toEqual([[], false]);
    settle(problem(409, "ERR_REFERENCED"));
    await r.settle();
    await reload();
    expect(dialog()?.querySelector('[data-telo-part="error-code"]')?.textContent).toBe("ERR_REFERENCED");
  });

  const tree = listingNode({ rowStyle: undefined, create: null, edit: null, delete: false, layout: { type: "tree", content, move: rename, reads: { parent: "priority" } } });
  it.each([
    ["row-menu", table({ rowActionsDisplay: "menu" }), todos],
    ["record-move", tree, [{ id: 1, text: "Plan", priority: null }, { id: 2, text: "Ship", priority: null }]],
  ])("is not asked from a menu left open: %s closes with the record", async (part, node, rows) => {
    const { r, refuse, reload } = await show([node], rows);
    await r.open(r.parts(part)[0]);
    expect(r.parts("menu-item").length).toBeGreaterThan(0);
    refuse(reads(403));
    await reload();
    expect(r.parts("menu-item")).toEqual([]);
  });
});

describe("a board", () => {
  const refusing = (...values: string[]): Refusal => ({ url }) => (values.includes(url.searchParams.get("status") ?? "") ? 403 : undefined);

  it("empties only the column refused, and hides its layout once no column seen holds a record", async () => {
    const { r, refuse, reload } = await show([board(statuses)], tasks);
    refuse(refusing("blocked"));
    await reload();
    const [, blocked] = r.parts("board-column");
    expect([texts(r, "board-card"), blocked.querySelector('[data-telo-part="error-code"]')?.textContent, blocked.querySelector('[data-telo-part="board-heading"]')?.textContent]).toEqual([
      ["Plan", "Ship"],
      "ERR_403",
      "blocked",
    ]);
    refuse(refusing("open", "blocked", "done"));
    await reload();
    expect([seen(r, "board-column"), codes(r)]).toEqual([[], ["ERR_403"]]);
    refuse(() => undefined);
    await reload();
    expect(texts(r, "board-card")).toEqual(["Plan", "Wait", "Ship"]);
  });

  it("keeps the other columns through every reload where one was refused from the start", async () => {
    const { r, reload } = await show([board(statuses)], tasks, refusing("blocked"));
    await reload();
    await reload();
    expect(texts(r, "board-card")).toEqual(["Plan", "Ship"]);
  });

  it("says no count over a column refused, though its values are counted", async () => {
    const open = [1, 2, 3].map((id) => ({ id, text: `Task ${id}`, status: "open" }));
    const { r, refuse } = await show([board({ property: "status", values: "present", labels: [] })], open);
    const heading = () => r.part("board-heading").textContent;
    const counted = heading();
    refuse(refusing("open"));
    await r.click(r.part("load-more"));
    expect([counted, heading()]).toEqual(["open (3)", "open"]);
  });

  it("reads the related records its columns are again once a further page of them was refused", async () => {
    const people = [{ id: 1, name: "Ada" }, { id: 2, name: "Grace" }];
    const assignee = { type: "collection", schema: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } } }, value: { root: "row", path: ["id"] }, label: row("name"), basePath: "/api/people", filters: {}, pageSize: 1 };
    const owned = [{ id: 1, text: "Plan", priority: 1 }, { id: 2, text: "Ship", priority: 2 }];
    const { r, refuse, reload } = await show([board({ property: "priority", values: "all", relation: "priority", labels: [] }, { relations: { priority: assignee } })], owned, undefined, { "/api/people": people });
    expect(texts(r, "board-card")).toEqual(["Plan"]);
    refuse(({ url }) => (url.pathname === "/api/people" && url.searchParams.has("cursor") ? 403 : undefined));
    await r.click(r.part("load-more"));
    expect([r.parts("board-column"), codes(r)]).toEqual([[], ["ERR_403"]]);
    refuse(() => undefined);
    await reload();
    expect(texts(r, "board-card")).toEqual(["Plan"]);
  });

  it("drops the columns read from the records when they are refused, and reads them anew once they answer", async () => {
    const { r, refuse, reload } = await show([board({ property: "status", values: "present", labels: [] })], tasks);
    const facet = (status: number): Refusal => ({ url }) => (url.searchParams.has("facet") ? status : undefined);
    const drawn = texts(r, "board-card");
    expect(drawn).toHaveLength(2);
    refuse(facet(403));
    await reload();
    refuse(facet(503));
    await reload();
    expect([r.parts("board-column"), r.parts("listing-empty"), codes(r)]).toEqual([[], [], ["ERR_503"]]);
    refuse(() => undefined);
    await reload();
    expect(texts(r, "board-card")).toEqual(drawn);
  });
});
