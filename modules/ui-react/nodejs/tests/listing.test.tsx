// @vitest-environment jsdom
import type { Binding } from "../src/browser/delegated.js";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import archiveRequest from "../../tests/__fixtures__/mutation/archive-request.json" with { type: "json" };
import { loadFixtureComponents, render, type Rendered } from "./harness.js";
import { FakeIntersections } from "./intersections.js";
import { buttonOf, call, filterField, filtersNode, memoryState, listingNode, pressOpening, promptOf, recordPages, todos, address, navigateTo } from "./spec-nodes.js";
import { boundTo, equalsTo, rule } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const cells = (r: Rendered, column: number) => r.parts("table-row").map((row) => row.children[column].textContent);
const show = (children: unknown[], rows: Record<string, unknown>[] = todos) =>
  render({ path: "/", loadModule: loadFixtureComponents, required: ["text"], collections: { "/api/todos": rows }, pages: { "/": { title: "Todos", children: children as never }, ...recordPages() } });

const row = (...path: string[]) => boundTo("row", ...path);
const archiving = (overrides: Record<string, unknown> = {}) =>
  call("/api/todos/archive", "Archive", { type: "object", properties: { id: { type: "integer" }, status: { type: "string" }, reason: { type: "string" } } }, {
    inputs: { id: row("id"), status: { value: "archived" }, reason: row("reason") },
    ...overrides,
  });
const archive = archiving();
const rename = call("/api/todos/rename", "Rename", { type: "object", properties: { text: { type: "string" } } }, { inputs: { text: row("text") }, confirm: "Rename this task?" });
const rejectSchema = { type: "object", required: ["id"], properties: { id: { type: "integer" }, reason: { type: "string", title: "Reason", minLength: 3 } } };
/** A call whose dialog asks for a reason before it is sent. */
const reject = call("/api/todos/reject", "Reject", rejectSchema, {
  inputs: { id: row("id"), reason: boundTo("prompt", "reason") },
  confirm: "Reject this task?",
  prompt: promptOf(rejectSchema, ["reason"]),
});
/** The values a row's failure tree draws: the error's code and message. */
const failureOf = (r: Rendered, at = 0) => [...r.parts("mutation-failure")[at].querySelectorAll('[data-telo-part="value"]')].map((value) => value.textContent);
/** A table whose rows offer two operations, and nothing else unless told. */
const acting = (overrides: Record<string, unknown> = {}) => listingNode({ rowActions: [archive, rename], create: null, edit: null, delete: false, ...overrides });
/** A table whose one row holds an address, in an application of two pages. */
const linked = (url: string, prefix: string) =>
  render({
    path: "/",
    prefix,
    collections: { "/api/todos": [{ id: 1, text: "Write the plan", url }] },
    pages: {
      "/": { title: "Todos", children: [listingNode({ rowStyle: undefined, columns: [{ header: "File", value: row("url"), present: { type: "string", format: "uri-reference" } }] })] },
      "/reports": { title: "Reports", children: [] },
    },
  });
const lists = (r: Rendered) => r.requests.filter((request) => request.startsWith("GET /api/todos?"));
const confirmation = () => document.querySelector<HTMLElement>('[data-surface="confirmation"]');
const confirming = () => confirmation()?.querySelector<HTMLButtonElement>('[data-telo-part="submit"]') as HTMLButtonElement;

describe("a table", () => {
  it("pages forward and back through cursors it keeps, and reports the rows it shows", async () => {
    rendered = await show([listingNode()]);
    expect(cells(rendered, 0)).toEqual(["Write the plan", "Review the plan"]);
    expect(rendered.part("pager-status").textContent).toBe("1–2 of 5");
    expect((rendered.part("pager-prev") as HTMLButtonElement).disabled).toBe(true);
    await rendered.click(rendered.part("pager-next"));
    await rendered.click(rendered.part("pager-next"));
    expect(cells(rendered, 0)).toEqual(["Record the demo"]);
    expect(rendered.part("pager-status").textContent).toBe("5–5 of 5");
    expect((rendered.part("pager-next") as HTMLButtonElement).disabled).toBe(true);
    await rendered.click(rendered.part("pager-prev"));
    expect(cells(rendered, 0)).toEqual(["Ship the renderer", "Write the docs"]);
    expect(rendered.part("pager-status").textContent).toBe("3–4 of 5");
  });

  it("reads in the order it starts in until the viewer chooses another, and draws no sort control when none is chosen", async () => {
    rendered = await show([listingNode({ sort: { sortable: ["text", "priority", "dueOn"], initial: "priority" } })]);
    expect(lists(rendered)).toEqual(["GET /api/todos?limit=2&sort=priority"]);
    await rendered.click(rendered.parts("table-sort")[1]);
    expect(rendered.requests.at(-1)).toBe("GET /api/todos?limit=2&sort=-priority");
    await rendered.unmount();
    rendered = await show([listingNode({ sort: { sortable: [], initial: "-priority" } })]);
    expect(lists(rendered)).toEqual(["GET /api/todos?limit=2&sort=-priority"]);
    expect(rendered.parts("table-sort")).toEqual([]);
  });

  it("shows no range of the records it reads when it shows no count", async () => {
    rendered = await show([listingNode({ show: { count: false } })]);
    expect(rendered.parts("pager-status")).toEqual([]);
    expect(rendered.parts("pager-next")).toHaveLength(1);
  });

  it("sorts by one column per click, from the first page", async () => {
    rendered = await show([listingNode()]);
    await rendered.click(rendered.part("pager-next"));
    const priority = rendered.parts("table-sort")[1];
    await rendered.click(priority);
    expect(cells(rendered, 1)).toEqual(["1", "2"]);
    expect(rendered.parts("table-header-cell")[1].getAttribute("data-sorted")).toBe("asc");
    await rendered.click(priority);
    expect(cells(rendered, 1)).toEqual(["5", "3"]);
    expect(rendered.parts("table-header-cell")[1].getAttribute("data-sorted")).toBe("desc");
    expect(rendered.requests.at(-1)).toBe("GET /api/todos?limit=2&sort=-priority");
    expect(rendered.parts("table-header-cell")[3].querySelector("button")).toBeNull();
  });

  it("styles rows and cells by their values, and shows a date as a date", async () => {
    rendered = await show([listingNode()]);
    expect(rendered.parts("table-row").map((row) => row.getAttribute("data-style"))).toEqual(["muted", null]);
    expect(rendered.parts("table-row")[1].children[1].getAttribute("data-style")).toBe("danger");
    expect(rendered.parts("table-row")[0].children[1].getAttribute("data-style")).toBe("strong");
    expect(cells(rendered, 2)).toEqual(["Oct 1, 2026", "Oct 7, 2026"]);
    expect(cells(rendered, 3)).toEqual(["Done", "Open"]);
  });

  it("obeys the filter bar around it and its own fixed filters", async () => {
    rendered = await show([filtersNode(listingNode({ filters: { isDone: { value: false } } }))]);
    const [text, priority] = rendered.parts("filter-input");
    const [done, status] = rendered.parts("filter-select");
    await rendered.click(rendered.part("pager-next"));
    await rendered.enter(text, "the");
    await rendered.commit(text, "enter");
    expect(rendered.requests.at(-1)).toBe("GET /api/todos?limit=2&isDone=false&text.contains=the");
    await rendered.choose(status, "open");
    // The list stays open for a second choice.
    await rendered.choose(status, "blocked");
    await rendered.escape();
    expect(status.textContent).toBe("open, blocked");
    await rendered.enter(priority, "3");
    await rendered.commit(priority, "blur");
    expect(rendered.requests.at(-1)).toBe(
      "GET /api/todos?limit=2&isDone=false&text.contains=the&status.in=open&status.in=blocked&priority.gte=3",
    );
    expect(cells(rendered, 0)).toEqual(["Ship the renderer", "Record the demo"]);
    expect(await rendered.choices(done)).toEqual(["Any", "Yes", "No"]);
    await rendered.enter(text, "nothing like this");
    await rendered.commit(text, "enter");
    expect(rendered.part("listing").getAttribute("data-state")).toBe("empty");
    expect(rendered.part("listing-empty").textContent).toBe("No rows.");
    await rendered.click(rendered.part("filters-reset"));
    expect(rendered.part("pager-status").textContent).toBe("1–2 of 4");
  });

  it("shows two filters on one property as one labelled range, and sends both ends", async () => {
    rendered = await show([filtersNode(listingNode())]);
    expect(rendered.parts("filter-label").map((label) => label.textContent)).toEqual(["Task", "Done", "Status", "Priority", "Due"]);
    const range = rendered.part("filter-group");
    expect(rendered.parts("filter-caption").map((caption) => caption.textContent)).toEqual(["from", "to"]);
    const [from, to] = [...range.querySelectorAll("input")];
    expect([from.type, from.getAttribute("aria-label"), to.getAttribute("aria-label")]).toEqual(["date", "Due from", "Due to"]);
    await rendered.enter(from, "2026-10-05");
    await rendered.commit(from, "enter");
    await rendered.enter(to, "2026-10-12");
    await rendered.commit(to, "blur");
    expect(rendered.requests.at(-1)).toBe("GET /api/todos?limit=2&dueOn.gte=2026-10-05&dueOn.lte=2026-10-12");
  });

  it("filters by a yes/no choice, and by none again when Any is chosen", async () => {
    rendered = await show([filtersNode(listingNode())]);
    const done = rendered.parts("filter-select")[0];
    await rendered.choose(done, "No");
    expect(rendered.requests.at(-1)).toBe("GET /api/todos?limit=2&isDone=false");
    expect(done.textContent).toBe("No");
    await rendered.choose(done, "Any");
    expect(rendered.requests.at(-1)).toBe("GET /api/todos?limit=2");
  });

  it("creates through its form, then reads the page it shows again", async () => {
    rendered = await show([listingNode()]);
    await rendered.click(rendered.part("pager-next"));
    await rendered.click(rendered.part("listing-create"));
    await rendered.enter(rendered.part("input"), "A new task");
    await rendered.click(rendered.part("submit"));
    expect(rendered.parts("surface")).toEqual([]);
    expect(rendered.part("pager-status").textContent).toBe("3–4 of 6");
    expect(cells(rendered, 0)).toEqual(["Ship the renderer", "Write the docs"]);
    expect(rendered.requests.filter((request) => request.startsWith("POST"))).toEqual(["POST /api/todos"]);
  });

  it("edits a row in place, prefilled, with a PATCH to the row", async () => {
    rendered = await show([listingNode()]);
    await rendered.click(rendered.parts("row-edit")[1]);
    const task = rendered.part("input") as HTMLInputElement;
    expect(task.value).toBe("Review the plan");
    expect(rendered.part("select").textContent).toBe("open");
    await rendered.enter(task, "Review it twice");
    await rendered.click(rendered.part("submit"));
    // The edit page reads the record before it is edited, and again once it is written; the row of the list is not what is sent back.
    expect(rendered.requests.filter((request) => request.endsWith("/api/todos/2"))).toEqual(["GET /api/todos/2", "PATCH /api/todos/2", "GET /api/todos/2"]);
    expect(cells(rendered, 0)).toEqual(["Write the plan", "Review it twice"]);
  });

  it("deletes after a confirmation whose action is marked dangerous", async () => {
    rendered = await show([listingNode()]);
    await rendered.click(rendered.parts("row-delete")[0]);
    const confirm = rendered.part("surface").querySelector('[data-telo-part="submit"]') as HTMLElement;
    expect(confirm.getAttribute("data-style")).toBe("danger");
    expect(confirm.parentElement?.getAttribute("data-telo-part")).toBe("form-actions");
    await rendered.click(rendered.part("cancel"));
    expect(rendered.requests.some((request) => request.startsWith("DELETE"))).toBe(false);
    await rendered.click(rendered.parts("row-delete")[0]);
    await rendered.click(rendered.part("surface").querySelector('[data-telo-part="submit"]') as HTMLElement);
    expect(rendered.requests).toContain("DELETE /api/todos/1");
    expect(rendered.part("pager-status").textContent).toBe("1–2 of 4");
  });

  it("deletes a record changed elsewhere after its page was closed: the closed page's validator is not sent", async () => {
    rendered = await show([listingNode()]);
    // Opening the record reads it; closing the page drops the validator kept for its path.
    await rendered.click(rendered.parts("row-edit")[0]);
    await rendered.click(rendered.part("cancel"));
    await fetch("/api/todos/1", { method: "PATCH", body: JSON.stringify({ text: "Changed elsewhere" }) });
    await rendered.click(rendered.parts("row-delete")[0]);
    await rendered.click(rendered.part("surface").querySelector('[data-telo-part="submit"]') as HTMLElement);
    expect([rendered.requests.includes("DELETE /api/todos/1"), (await fetch("/api/todos/1")).status]).toEqual([true, 404]);
  });

  it("refuses a delete of a record changed since it was read, shows why, and reads the listing again", async () => {
    rendered = await show([listingNode()]);
    rendered.answer("/api/todos/1", ({ method }) =>
      method === "DELETE"
        ? json({ type: "about:blank", title: "Precondition Failed", status: 412, detail: "The task changed since it was read.", code: "ERR_CRUD_PRECONDITION_FAILED" }, 412)
        : json(todos[0]),
    );
    const lists = () => rendered!.requests.filter((request) => request.startsWith("GET /api/todos?")).length;
    const before = lists();
    await rendered.click(rendered.parts("row-delete")[0]);
    await rendered.click(rendered.part("surface").querySelector('[data-telo-part="submit"]') as HTMLElement);
    expect(rendered.part("surface").querySelector('[data-telo-part="error-code"]')?.textContent).toBe("ERR_CRUD_PRECONDITION_FAILED");
    expect(lists()).toBe(before + 1);
  });

  it("lists, creates, edits and deletes under the mount, and reloads on the change it announces", async () => {
    rendered = await render({ path: "/", prefix: "/admin", required: ["text"], collections: { "/api/todos": todos }, pages: { "/": { title: "Todos", children: [listingNode()] }, ...recordPages() } });
    await rendered.click(rendered.part("listing-create"));
    await rendered.enter(rendered.part("input"), "A new task");
    await rendered.click(rendered.part("submit"));
    await rendered.click(rendered.parts("row-edit")[1]);
    await rendered.enter(rendered.part("input"), "Review it twice");
    await rendered.click(rendered.part("submit"));
    await rendered.click(rendered.parts("row-delete")[0]);
    await rendered.click(rendered.part("surface").querySelector('[data-telo-part="submit"]') as HTMLElement);
    expect(rendered.requests).toEqual([
      "GET /admin/_telo/ui/app",
      "GET /admin/_telo/ui/page?path=%2F",
      "GET /admin/_telo/ui/layout?id=main",
      "GET /admin/api/todos?limit=2",
      "GET /admin/_telo/ui/page?path=%2Ftodos%2Fnew",
      "POST /admin/api/todos",
      "GET /admin/api/todos?limit=2",
      "GET /admin/_telo/ui/page?path=%2Ftodos%2F2",
      "GET /admin/api/todos/2",
      "PATCH /admin/api/todos/2",
      "GET /admin/api/todos/2",
      "GET /admin/api/todos?limit=2",
      "DELETE /admin/api/todos/1",
      "GET /admin/api/todos?limit=2",
    ]);
    expect(cells(rendered, 0)).toEqual(["Review it twice", "Ship the renderer"]);
  });

  it.each([
    [401, { type: "about:blank", title: "Unauthorized", status: 401 }, "ERR_UI_UNAUTHORIZED", "You are not signed in, or your session has ended."],
    [403, { type: "about:blank", title: "Forbidden", status: 403 }, "ERR_UI_FORBIDDEN", "You are not allowed to do this."],
    [500, { type: "about:blank", title: "Internal Server Error", status: 500 }, "ERR_UI_REQUEST_FAILED", "The request failed with status 500."],
    // An unclaimed coded failure is shown under its own code, with its detail.
    [500, { type: "about:blank", title: "Internal Server Error", status: 500, detail: "The todos could not be read.", code: "ERR_TODOS_UNREADABLE" }, "ERR_TODOS_UNREADABLE", "The todos could not be read."],
  ])("shows a %i from its collection as its own error node, the page around it intact", async (status, body, code, message) => {
    rendered = await render({
      path: "/",
      pages: { "/": { title: "Todos", children: [{ type: "text", text: "Above" }, listingNode()] } },
      answers: { "/api/todos": () => new Response(JSON.stringify(body), { status }) },
    });
    expect(rendered.part("listing").getAttribute("data-state")).toBe("error");
    expect(rendered.part("error-code").textContent).toBe(code);
    expect(rendered.part("error-message").textContent).toBe(message);
    expect(rendered.part("text").textContent).toBe("Above");
    expect(rendered.part("page").getAttribute("data-state")).toBe("idle");
  });

  it("asks once for a typed filter, when it is committed by Enter or by leaving the field", async () => {
    rendered = await show([filtersNode(listingNode())]);
    const text = rendered.parts("filter-input")[0];
    const lists = () => rendered!.requests.filter((request) => request.startsWith("GET /api/todos?")).length;
    const before = lists();
    for (const typed of ["t", "th", "the"]) await rendered.enter(text, typed);
    expect(lists()).toBe(before);
    await rendered.commit(text, "enter");
    expect(lists()).toBe(before + 1);
    expect(rendered.requests.at(-1)).toBe("GET /api/todos?limit=2&text.contains=the");
    // Leaving the field with nothing new typed asks for nothing.
    await rendered.commit(text, "blur");
    expect(lists()).toBe(before + 1);
    await rendered.enter(text, "plan");
    await rendered.commit(text, "blur");
    expect(lists()).toBe(before + 2);
    expect(rendered.requests.at(-1)).toBe("GET /api/todos?limit=2&text.contains=plan");
  });

  it("keeps a refused delete in its dialog, with the grid and its rows as they were", async () => {
    rendered = await show([listingNode()]);
    rendered.answer("/api/todos/1", () => new Response(JSON.stringify({ type: "about:blank", title: "Conflict", status: 409, detail: "It is referenced.", code: "ERR_REFERENCED" }), { status: 409 }));
    await rendered.click(rendered.parts("row-delete")[0]);
    await rendered.click(rendered.part("surface").querySelector('[data-telo-part="submit"]') as HTMLElement);
    const dialog = rendered.part("surface");
    expect(dialog.querySelector('[data-telo-part="error-code"]')?.textContent).toBe("ERR_REFERENCED");
    expect(dialog.querySelector('[data-telo-part="error-message"]')?.textContent).toContain("It is referenced.");
    expect(rendered.part("listing").getAttribute("data-state")).toBe("idle");
    expect(cells(rendered, 0)).toEqual(["Write the plan", "Review the plan"]);
    await rendered.click(rendered.part("cancel"));
    expect(rendered.parts("surface")).toEqual([]);
    expect(rendered.parts("error")).toEqual([]);
  });

  it.each([
    ["/files/a.pdf", "/admin/files/a.pdf"],
    ["https://example.com/a", "https://example.com/a"],
    ["mailto:ada@example.com", "mailto:ada@example.com"],
    ["//host/x", undefined],
    ["javascript:alert(1)", undefined],
    ["/files/\ta.pdf", undefined],
    ["files/a.pdf", undefined],
  ])("shows %j, in a column the model calls an address, as a link only where a link may hold it", async (url, href) => {
    rendered = await render({
      path: "/",
      prefix: "/admin",
      collections: { "/api/todos": [{ id: 1, text: "Write the plan", url }] },
      pages: { "/": { title: "Todos", children: [listingNode({ rowStyle: undefined, columns: [{ header: "Task", value: row("text"), present: { type: "string" } }, { header: "File", value: row("url"), present: { type: "string", format: "uri" } }] })] } },
    });
    const [task, file] = [...rendered.part("table-row").children];
    expect(file.textContent).toBe(url);
    // None of these is a page of the application, so each opens beside it.
    expect([...file.querySelectorAll("a")].map((link) => [link.getAttribute("data-telo-part"), link.getAttribute("href"), link.textContent, link.getAttribute("target"), link.getAttribute("rel")])).toEqual(
      href === undefined ? [] : [["link", href, url, "_blank", "noopener"]],
    );
    // A value the model does not call an address is never a link.
    expect(task.querySelector("a")).toBeNull();
  });

  it.each(["/admin", ""])("leaves a click on a cell's link to a file under the mount %j to the browser", async (prefix) => {
    rendered = await linked("/files/a.pdf", prefix);
    const link = rendered.part("link");
    expect(link.getAttribute("href")).toBe(`${prefix}/files/a.pdf`);
    expect(await rendered.click(link)).toBe(false);
    expect(window.location.pathname).toBe(`${prefix}/`);
    expect(document.title).toBe("Todos · Test App");
  });

  it("moves within the application on a cell's link to one of its pages", async () => {
    rendered = await linked("/reports", "/admin");
    const link = rendered.part("link");
    expect([link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")]).toEqual(["/admin/reports", null, null]);
    expect(await rendered.click(link)).toBe(true);
    expect(window.location.pathname).toBe("/admin/reports");
    expect(document.title).toBe("Reports · Test App");
    expect(rendered.reloads).toBe(0);
  });

  it("offers each row's operations as labelled buttons in the order declared, before edit and delete", async () => {
    rendered = await show([acting({ edit: listingNode().edit, delete: true })]);
    const actions = rendered.part("row-actions");
    expect([...actions.children].map((button) => [button.getAttribute("data-telo-part"), button.textContent])).toEqual([
      ["row-action", "Archive"],
      ["row-action", "Rename"],
      ["row-edit", ""],
      ["row-delete", ""],
    ]);
    rendered.unmount();
    // Operations alone are enough for the column.
    rendered = await show([acting()]);
    expect(rendered.parts("row-actions")).toHaveLength(2);
    expect(rendered.parts("table-header-cell")).toHaveLength(5);
  });

  it("sends a row's operation at once with what it binds of the row, then reloads every table over the collection where it was", async () => {
    let finish: (response: Response) => void = () => {};
    rendered = await show([acting(), acting()]);
    rendered.answer("/api/todos/archive", () => new Promise<Response>((resolve) => (finish = resolve)));
    await rendered.click(rendered.parts("pager-next")[1]);
    const before = lists(rendered).length;
    // The second row of the first table.
    const pressedButton = rendered.parts("row-action").filter((button) => button.textContent === "Archive")[1];
    await rendered.click(pressedButton);
    // `reason` names nothing in the row, so it is left out.
    expect(rendered.sent).toEqual([{ request: "POST /api/todos/archive", contentType: "application/json", body: archiveRequest }]);
    expect([pressedButton.getAttribute("data-state"), (pressedButton as HTMLButtonElement).disabled]).toEqual(["submitting", true]);
    expect(rendered.parts("row-action").filter((button) => button.hasAttribute("data-state"))).toEqual([pressedButton]);
    expect(confirmation()).toBeNull();
    // The body of a success is not read.
    finish(new Response("done", { status: 200 }));
    await rendered.settle();
    expect(pressedButton.getAttribute("data-state")).toBeNull();
    expect(lists(rendered).slice(before)).toHaveLength(2);
    expect(rendered.parts("pager-status").map((status) => status.textContent)).toEqual(["1–2 of 5", "3–4 of 5"]);
    expect(rendered.parts("error")).toEqual([]);
  });

  it("takes no press of a row while its last is pending, and sends another row's at once", async () => {
    const finishes: ((response: Response) => void)[] = [];
    rendered = await show([acting({ delete: true })]);
    rendered.answer("/api/todos/archive", () => new Promise<Response>((resolve) => finishes.push(resolve)));
    const rowWrites = (at: number) => [...rendered!.parts("table-row")[at].querySelectorAll<HTMLButtonElement>('[data-telo-part="row-action"], [data-telo-part="row-delete"]')];
    const archives = () => rendered!.parts("row-action").filter((button) => button.textContent === "Archive");
    const before = lists(rendered).length;
    // Two presses before anything is drawn again: the second finds no disabled
    // button to stop it, and still sends nothing.
    const [first] = archives();
    await act(async () => {
      for (let press = 0; press < 2; press++) first.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(rendered.sent).toHaveLength(1);
    expect(rowWrites(0).map((button) => button.disabled)).toEqual([true, true, true]);
    expect(rowWrites(1).map((button) => button.disabled)).toEqual([false, false, false]);
    await rendered.click(archives()[1]);
    expect(rendered.sent.map((each) => each.body)).toEqual([{ id: 1, status: "archived" }, { id: 2, status: "archived" }]);
    finishes[0](new Response(null, { status: 204 }));
    finishes[1](new Response(JSON.stringify({ type: "about:blank", title: "Conflict", status: 409, detail: "It is referenced.", code: "ERR_REFERENCED" }), { status: 409 }));
    await rendered.settle();
    expect([...rowWrites(0), ...rowWrites(1)].map((button) => button.disabled)).toEqual([false, false, false, false, false, false]);
    expect(lists(rendered).length).toBeGreaterThan(before);
    // The refused row draws its failure beside its button, which stays.
    expect(failureOf(rendered)).toEqual(["ERR_REFERENCED", "It is referenced."]);
    expect(rendered.parts("mutation-failure")[0].closest('[data-telo-part="table-row"]')).toBe(rendered.parts("table-row")[1]);
  });

  it("draws a row's answer in place of its button, keeps it through the reload its success triggers, and drops it when the row leaves the page", async () => {
    const answering = archiving({
      answer: { type: "object", properties: { receipt: { type: "string", format: "uri-reference" } } },
      result: { type: "value", value: boundTo("result", "receipt"), present: { type: "string", format: "uri-reference" }, text: "Receipt" },
    });
    rendered = await show([acting({ rowActions: [answering] })]);
    rendered.answer("/api/todos/archive", () => new Response(JSON.stringify({ receipt: "/files/receipt-1.pdf" }), { status: 200 }));
    const before = lists(rendered).length;
    await rendered.click(rendered.parts("row-action")[0]);
    expect(lists(rendered)).toHaveLength(before + 1);
    const answer = rendered.part("mutation-result");
    expect(answer.closest('[data-telo-part="table-row"]')).toBe(rendered.parts("table-row")[0]);
    expect([...answer.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["Receipt", "/files/receipt-1.pdf"]]);
    expect(rendered.parts("row-action").map((button) => button.closest('[data-telo-part="table-row"]'))).toEqual([rendered.parts("table-row")[1]]);
    await rendered.click(rendered.part("pager-next"));
    expect(rendered.parts("mutation-result")).toEqual([]);
    await rendered.click(rendered.part("pager-prev"));
    expect(rendered.parts("mutation-result")).toEqual([]);
    expect(rendered.parts("row-action")).toHaveLength(2);
  });

  it("makes a row's button unavailable by the call's own condition over the row: focusable, its reason in a tooltip, and a press sends nothing", async () => {
    const enabled = [rule(equalsTo(row("isDone"), false), "Already done.")];
    rendered = await show([acting({ rowActions: [archiving({ enabled })] })]);
    const [done, open] = rendered.parts("row-action");
    expect([done.getAttribute("aria-disabled"), done.hasAttribute("disabled"), open.hasAttribute("aria-disabled")]).toEqual(["true", false, false]);
    await rendered.focus(done);
    expect([rendered.part("tooltip").textContent, done.getAttribute("aria-describedby")]).toEqual(["Already done.", rendered.part("tooltip").id]);
    expect(done.parentElement!.children.length).toBe(1);
    await rendered.click(done);
    expect(rendered.sent).toEqual([]);
  });

  it("sends the presses of two rows at once: each names its own record, not the url they share", async () => {
    const finishes: ((response: Response) => void)[] = [];
    rendered = await show([acting()]);
    rendered.answer("/api/todos/archive", () => new Promise<Response>((resolve) => finishes.push(resolve)));
    await rendered.click(rendered.parts("row-action")[0]);
    await rendered.click(rendered.parts("row-action")[2]);
    expect(rendered.sent.map((each) => each.body)).toEqual([
      { id: 1, status: "archived" },
      { id: 2, status: "archived" },
    ]);
    for (const finish of finishes) finish(new Response(null, { status: 204 }));
    await rendered.settle();
  });

  it("asks a row operation's question first, in a confirmation whose button is the operation, and closes it once it is done", async () => {
    let finish: (response: Response) => void = () => {};
    rendered = await show([acting()]);
    rendered.answer("/api/todos/rename", () => new Promise<Response>((resolve) => (finish = resolve)));
    await rendered.click(rendered.parts("row-action")[1]);
    expect(confirmation()?.querySelector('[data-telo-part="surface-title"]')?.textContent).toBe("Rename this task?");
    expect([confirming().textContent, confirming().getAttribute("data-style")]).toEqual(["Rename", null]);
    expect(rendered.sent).toEqual([]);
    await rendered.click(confirming());
    expect(rendered.sent.map((each) => [each.request, each.body])).toEqual([["POST /api/todos/rename", { text: "Write the plan" }]]);
    expect(confirming().disabled).toBe(true);
    const before = lists(rendered).length;
    finish(new Response(null, { status: 204 }));
    await rendered.settle();
    expect(confirmation()).toBeNull();
    expect(lists(rendered)).toHaveLength(before + 1);
  });

  it("does not send an operation whose question is declined", async () => {
    rendered = await show([acting()]);
    await rendered.click(rendered.parts("row-action")[1]);
    await rendered.click(rendered.part("cancel"));
    expect(confirmation()).toBeNull();
    expect(rendered.sent).toEqual([]);
  });

  it.each([
    ["a 401", () => new Response(null, { status: 401 }), "ERR_UI_UNAUTHORIZED", "You are not signed in, or your session has ended."],
    ["a 403", () => new Response(null, { status: 403 }), "ERR_UI_FORBIDDEN", "You are not allowed to do this."],
    ["a 409", () => new Response(JSON.stringify({ type: "about:blank", title: "Conflict", status: 409, detail: "It is referenced.", code: "ERR_REFERENCED" }), { status: 409 }), "ERR_REFERENCED", "It is referenced."],
    [
      "a 400",
      () => new Response(JSON.stringify({ type: "about:blank", title: "Bad Request", status: 400, detail: "The request is not valid.", code: "ERR_INPUT_INVALID", data: { issues: [{ pointer: "/body/id", keyword: "type", params: { type: "integer" } }] } }), { status: 400 }),
      "ERR_INPUT_INVALID",
      "The request is not valid.",
    ],
  ])("draws %s to a row operation asked nothing as its failure beside its button, reloads nothing, and clears it on the next press", async (name, respond, code, message) => {
    rendered = await show([acting()]);
    rendered.answer("/api/todos/archive", respond);
    const before = lists(rendered).length;
    await rendered.click(rendered.parts("row-action")[0]);
    expect(confirmation()).toBeNull();
    expect(failureOf(rendered)).toEqual([code, message]);
    expect(lists(rendered)).toHaveLength(before);
    expect(rendered.part("listing").getAttribute("data-state")).toBe("idle");
    rendered.answer("/api/todos/archive", () => new Response(null, { status: 204 }));
    await rendered.click(rendered.parts("row-action")[0]);
    expect(rendered.sent.map((each) => each.request)).toEqual(["POST /api/todos/archive", "POST /api/todos/archive"]);
    expect(rendered.parts("mutation-failure")).toEqual([]);
    expect(lists(rendered)).toHaveLength(before + 1);
  });

  it.each([
    [
      "no answer at all",
      () => {
        throw new TypeError("Failed to fetch");
      },
      "ERR_UI_REQUEST_FAILED",
      "The request failed: Failed to fetch",
    ],
    ["a 503", () => new Response(null, { status: 503 }), "ERR_UI_REQUEST_FAILED", "The request failed with status 503."],
  ])("draws %s to a row operation as its failure and reads the listing again, since the outcome is unknown", async (name, respond, code, message) => {
    rendered = await show([acting()]);
    rendered.answer("/api/todos/archive", respond);
    const before = lists(rendered).length;
    await rendered.click(rendered.parts("row-action")[0]);
    expect([failureOf(rendered), lists(rendered).length]).toEqual([[code, message], before + 1]);
  });

  it("shows a refusal to a row operation it asked about in that confirmation, and sends it again on confirm", async () => {
    rendered = await show([acting()]);
    rendered.answer("/api/todos/rename", () => new Response(JSON.stringify({ type: "about:blank", title: "Conflict", status: 409, detail: "That name is taken.", code: "ERR_TAKEN" }), { status: 409 }));
    await rendered.click(rendered.parts("row-action")[1]);
    await rendered.click(confirming());
    const dialog = confirmation() as HTMLElement;
    expect([dialog.querySelector('[data-telo-part="error-code"]')?.textContent, dialog.querySelector('[data-telo-part="error-message"]')?.textContent]).toEqual(["ERR_TAKEN", "That name is taken."]);
    expect(rendered.parts("mutation-failure")).toEqual([]);
    rendered.answer("/api/todos/rename", () => new Response(null, { status: 204 }));
    await rendered.click(confirming());
    expect(confirmation()).toBeNull();
    expect(rendered.sent).toHaveLength(2);
  });

  it("opens a row operation's prompt, and sends what it entered with what the row binds", async () => {
    rendered = await show([acting({ rowActions: [reject] })]);
    rendered.answer("/api/todos/reject", () => new Response(null, { status: 204 }));
    await rendered.click(rendered.parts("row-action")[0]);
    const dialog = confirmation() as HTMLElement;
    expect(dialog.querySelector('[data-telo-part="surface-title"]')?.textContent).toBe("Reject this task?");
    expect([...dialog.querySelectorAll('[data-telo-part="label"]')].map((label) => label.textContent)).toEqual(["Reason"]);
    expect(rendered.sent).toEqual([]);
    await rendered.enter(dialog.querySelector('[data-telo-part="input"]') as Element, "Out of scope");
    const before = lists(rendered).length;
    await rendered.click(confirming());
    expect(rendered.sent.map((each) => [each.request, each.body])).toEqual([["POST /api/todos/reject", { id: 1, reason: "Out of scope" }]]);
    expect(confirmation()).toBeNull();
    expect(lists(rendered)).toHaveLength(before + 1);
  });

  it("opens a prompt with no question under the operation's label, and leaves an empty field out of the record", async () => {
    rendered = await show([acting({ rowActions: [{ ...reject, confirm: undefined }] })]);
    rendered.answer("/api/todos/reject", () => new Response(null, { status: 204 }));
    await rendered.click(rendered.parts("row-action")[0]);
    expect(confirmation()?.querySelector('[data-telo-part="surface-title"]')?.textContent).toBe("Reject");
    await rendered.click(confirming());
    expect(rendered.sent.map((each) => each.body)).toEqual([{ id: 1 }]);
  });

  it("refuses in the page what the input model refuses of a prompt's field, and sends nothing", async () => {
    rendered = await show([acting({ rowActions: [reject] })]);
    await rendered.click(rendered.parts("row-action")[0]);
    await rendered.enter(confirmation()?.querySelector('[data-telo-part="input"]') as Element, "No");
    await rendered.click(confirming());
    expect(rendered.sent).toEqual([]);
    expect(confirmation()?.querySelector('[data-telo-part="field-error"]')?.textContent).toBeTruthy();
  });

  it("shows a prompt's 400 on the field it names and the rest under the fields, keeping what was entered", async () => {
    rendered = await show([acting({ rowActions: [reject] })]);
    rendered.answer(
      "/api/todos/reject",
      () => new Response(JSON.stringify({ type: "about:blank", title: "Bad Request", status: 400, detail: "The request is not valid.", code: "ERR_INPUT_INVALID", data: { issues: [{ pointer: "/body/reason", keyword: "required", params: { missingProperty: "reason" } }, { pointer: "/body/id", keyword: "invalid", params: {} }] } }), { status: 400 }),
    );
    const before = lists(rendered).length;
    await rendered.click(rendered.parts("row-action")[0]);
    await rendered.click(confirming());
    const dialog = confirmation() as HTMLElement;
    expect(dialog.querySelector('[data-telo-part="field-error"]')?.textContent).toBe("Is required");
    expect(dialog.querySelector('[data-telo-part="form-error"]')?.textContent).toBe("id: Is not valid");
    expect(dialog.querySelector('[data-telo-part="error"]')).toBeNull();
    expect(lists(rendered)).toHaveLength(before);
    rendered.answer("/api/todos/reject", () => new Response(null, { status: 204 }));
    await rendered.enter(dialog.querySelector('[data-telo-part="input"]') as Element, "Out of scope");
    await rendered.click(confirming());
    expect(rendered.sent.map((each) => each.body)).toEqual([{ id: 1 }, { id: 1, reason: "Out of scope" }]);
    expect(confirmation()).toBeNull();
  });

  it("dismisses a refused row operation when its confirmation is closed", async () => {
    rendered = await show([acting()]);
    rendered.answer("/api/todos/rename", () => new Response(null, { status: 500 }));
    await rendered.click(rendered.parts("row-action")[1]);
    await rendered.click(confirming());
    await rendered.click(rendered.part("cancel"));
    expect(confirmation()).toBeNull();
    expect(rendered.parts("error")).toEqual([]);
    expect(rendered.sent).toHaveLength(1);
  });
});

const many = Array.from({ length: 13 }, (_, index) => ({ id: index + 1, text: `Task ${index + 1}`, isDone: false, priority: 1 }));
const appending = (overrides: Record<string, unknown> = {}) => listingNode({ paging: "more", rowStyle: undefined, ...overrides });

describe("a listing", () => {
  afterEach(() => {
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    FakeIntersections.all = [];
  });

  it("appends the next page under more, counting from the total, and drops its control on the last page", async () => {
    rendered = await show([appending()]);
    expect(rendered.part("pager-status").textContent).toBe("1–2 of 5");
    await rendered.click(rendered.part("load-more"));
    await rendered.click(rendered.part("load-more"));
    expect(cells(rendered, 0)).toEqual(["Write the plan", "Review the plan", "Ship the renderer", "Write the docs", "Record the demo"]);
    expect(rendered.part("pager-status").textContent).toBe("1–5 of 5");
    expect(rendered.parts("load-more")).toEqual([]);
    expect(lists(rendered)).toEqual(["GET /api/todos?limit=2", "GET /api/todos?limit=2&cursor=Mg", "GET /api/todos?limit=2&cursor=NA"]);
  });

  it("reloads three loaded pages in order, each with the cursor the one before answered, keeping each record's element", async () => {
    rendered = await show([appending()]);
    await rendered.click(rendered.part("load-more"));
    await rendered.click(rendered.part("load-more"));
    const first = rendered.parts("table-row")[0];
    await rendered.click(rendered.parts("row-edit")[3]);
    await rendered.enter(rendered.part("input"), "Write the docs again");
    await rendered.click(rendered.part("submit"));
    expect(lists(rendered).slice(3)).toEqual(["GET /api/todos?limit=2", "GET /api/todos?limit=2&cursor=Mg", "GET /api/todos?limit=2&cursor=NA"]);
    expect(cells(rendered, 0)).toEqual(["Write the plan", "Review the plan", "Ship the renderer", "Write the docs again", "Record the demo"]);
    expect(rendered.parts("table-row")[0]).toBe(first);
  });

  it("with more than ten pages loaded reloads the first alone, in place, and draws a written record from the write's answer", async () => {
    rendered = await show([appending({ pageSize: 1 })], many);
    for (let page = 1; page < 12; page++) await rendered.click(rendered.part("load-more"));
    expect(rendered.parts("table-row")).toHaveLength(12);
    const before = lists(rendered).length;
    await rendered.click(rendered.parts("row-edit")[11]);
    await rendered.enter(rendered.part("input"), "Task twelve, rewritten");
    await rendered.click(rendered.part("submit"));
    expect(lists(rendered).slice(before)).toEqual(["GET /api/todos?limit=1"]);
    expect(rendered.parts("table-row")).toHaveLength(12);
    expect(cells(rendered, 0)[11]).toBe("Task twelve, rewritten");
  });

  it("returns to its first page on a filter or a sort, which is no reload", async () => {
    rendered = await show([filtersNode(appending())]);
    await rendered.click(rendered.part("load-more"));
    await rendered.click(rendered.parts("table-sort")[0]);
    expect(rendered.parts("table-row")).toHaveLength(2);
    await rendered.click(rendered.part("load-more"));
    await rendered.choose(rendered.parts("filter-select")[0], "No");
    expect(rendered.parts("table-row")).toHaveLength(2);
    expect(lists(rendered).at(-1)).toBe("GET /api/todos?limit=2&sort=text&isDone=false");
  });

  it("under scroll loads the next page when its end comes into view, and through its control from the keyboard", async () => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersections;
    rendered = await show([appending({ paging: "scroll" })]);
    await rendered.focus(rendered.part("load-more"));
    await rendered.click(rendered.part("load-more"));
    expect(rendered.parts("table-row")).toHaveLength(4);
    expect(document.activeElement).toBe(rendered.part("load-more"));
    // In view, it reads on while a further page exists.
    await FakeIntersections.show(rendered.part("load-more"), true, rendered);
    expect(rendered.parts("table-row")).toHaveLength(5);
    expect(lists(rendered)).toHaveLength(3);
  });

  it("draws only the pages near the viewport, standing in for the rest, and keeps one holding the focus", async () => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersections;
    rendered = await show([appending()]);
    await rendered.click(rendered.part("load-more"));
    const [firstPage, secondPage] = rendered.parts("table-body");
    await FakeIntersections.show(firstPage, false, rendered);
    expect(cells(rendered, 0)).toEqual(["Ship the renderer", "Write the docs"]);
    await FakeIntersections.show(firstPage, true, rendered);
    await rendered.focus(secondPage.querySelector("button") as HTMLElement);
    await FakeIntersections.show(secondPage, false, rendered);
    expect(rendered.parts("table-row")).toHaveLength(4);
  });

  it("keeps an inline edit form's entered values across a reload another record's change causes", async () => {
    rendered = await show([listingNode({ rowActions: [archive], edit: pressOpening("edit", { type: "inline" }) })]);
    rendered.answer("/api/todos/archive", () => new Response(null, { status: 204 }));
    await rendered.click(rendered.parts("row-edit")[0]);
    await rendered.enter(rendered.part("input"), "Half typed");
    await rendered.click(rendered.parts("row-action")[1]);
    expect(lists(rendered)).toHaveLength(2);
    expect((rendered.part("table-detail").querySelector('[data-telo-part="input"]') as HTMLInputElement).value).toBe("Half typed");
  });

  it("swaps to its compact layout across the breakpoint, keeping an open edit form and what it holds", async () => {
    const compact = { type: "table", columns: [{ header: "Task", value: row("text"), present: { type: "string" }, labels: [] }], reads: {} };
    rendered = await show([listingNode({ compact })]);
    await rendered.click(rendered.parts("row-edit")[0]);
    await rendered.enter(rendered.part("input"), "Still typing");
    await rendered.setNarrow(true);
    expect(rendered.parts("table-header-cell").map((cell) => cell.textContent)).toEqual(["Task", ""]);
    expect((rendered.part("input") as HTMLInputElement).value).toBe("Still typing");
    expect(lists(rendered)).toHaveLength(1);
  });

  it("draws its own empty node where the records would be", async () => {
    rendered = await show([listingNode({ empty: { type: "text", text: "Nothing to do." } })], []);
    expect(rendered.part("listing-empty").textContent).toBe("Nothing to do.");
  });

  it("draws an error node for a layout this renderer does not draw", async () => {
    rendered = await show([listingNode({ layout: { type: "orbit", reads: {} } })]);
    expect(rendered.part("error-message").textContent).toBe("This renderer does not draw a 'orbit' layout.");
  });
});

const authorSchema = { type: "object", properties: { id: { type: "integer" }, name: { type: "string" }, url: { type: "string" } } };
const authors = [
  { id: 1, name: "Ada", url: "/authors/1" },
  { id: 2, name: "Grace", url: "/authors/2" },
  { id: 3, name: "Linus", url: "/authors/3" },
];
const posts = [
  { id: 1, text: "On engines", authorId: 1 },
  { id: 2, text: "On compilers", authorId: 2 },
  { id: 3, text: "On kernels", authorId: 3 },
  { id: 4, text: "On notes", authorId: 1 },
];
/** The related authors, as a presentation's relation reaches them. */
export const authorsSource = {
  type: "collection",
  schema: authorSchema,
  value: { root: "row", path: ["id"] },
  label: row("name"),
  to: navigateTo(address(boundTo("row", "url"))),
  basePath: "/api/authors",
  filters: {},
  pageSize: 2,
};
const postsListing = () =>
  listingNode({
    basePath: "/api/posts",
    pageSize: 25,
    rowStyle: undefined,
    create: undefined,
    edit: undefined,
    delete: false,
    relations: { authorId: authorsSource },
    columns: [
      { header: "Post", value: row("text"), present: { type: "string" }, labels: [] },
      { header: "Author", value: row("authorId"), relation: "authorId", present: { type: "integer" }, labels: [] },
    ],
  });

describe("a listing's related records", () => {
  it("shows each related record's label, linked, read with in in batches of the relation's page size, each key once", async () => {
    rendered = await render({ path: "/", collections: { "/api/posts": posts, "/api/authors": authors }, pages: { "/": { title: "Posts", children: [postsListing()] } } });
    expect(cells(rendered, 1)).toEqual(["Ada", "Grace", "Linus", "Ada"]);
    expect(rendered.parts("table-row")[1].querySelector("a")?.getAttribute("href")).toBe("/authors/2");
    expect(rendered.requests.filter((request) => request.startsWith("GET /api/authors"))).toEqual([
      "GET /api/authors?limit=2&id.in=1&id.in=2",
      "GET /api/authors?limit=2&id.in=3",
    ]);
  });

  it("reads the labels again on a change announced for the relation's source", async () => {
    rendered = await render({
      path: "/",
      loadModule: loadFixtureComponents,
      collections: { "/api/posts": posts, "/api/authors": authors },
      pages: { "/": { title: "Posts", children: [postsListing(), { type: "component", module: { digest: "c".repeat(64), name: "components.js" }, export: "HostProbe", abi: "ui_react-1", external: ["react"], stylesheets: [], props: { basePath: { value: "/api/authors" } } }] } },
    });
    const asked = () => rendered!.requests.filter((request) => request.startsWith("GET /api/authors")).length;
    expect(asked()).toBe(2);
    await rendered.click(rendered.fixture("notify"));
    expect(asked()).toBe(4);
    expect(lists(rendered)).toEqual([]);
  });
});

describe("a listing over a templated path", () => {
  const commands = (runner: string) => [{ id: 1, text: `${runner} first` }];
  const runnerListing = (name: Binding) =>
    listingNode({
      basePath: { path: "/api/runners/{name}/commands", pathParams: { name } },
      columns: [{ header: "Task", value: row("text"), present: { type: "string" }, labels: [] }],
      create: undefined,
      edit: undefined,
      delete: false,
    });
  const sendTo = (runner: string) => buttonOf(call(`/api/runners/${runner}/commands`, `Send to ${runner}`, { type: "object", properties: {} }));
  const showRunner = (children: unknown[]) =>
    render({
      path: "/runners/a",
      collections: { "/api/runners/a/commands": commands("a"), "/api/runners/b/commands": commands("b") },
      pages: { "/runners/{name}": { title: "Runner", children: children as never } },
    });
  const reads = (r: Rendered, runner: string) => r.requests.filter((request) => request.startsWith(`GET /api/runners/${runner}/commands?`));

  it("reads the path its page's variables fill, and reloads on a write under that path and no other", async () => {
    rendered = await showRunner([runnerListing(boundTo("params", "name")), sendTo("b"), sendTo("a")]);
    expect([reads(rendered, "a"), reads(rendered, "b"), cells(rendered, 0)]).toEqual([["GET /api/runners/a/commands?limit=2"], [], ["a first"]]);
    await rendered.click(rendered.parts("button")[0]);
    expect(reads(rendered, "a")).toHaveLength(1);
    await rendered.click(rendered.parts("button")[1]);
    expect(reads(rendered, "a")).toHaveLength(2);
  });

  it("reads nothing and draws its failure while the path does not resolve", async () => {
    rendered = await showRunner([runnerListing(boundTo("params", "nope"))]);
    expect([rendered.part("listing").getAttribute("data-state"), rendered.part("error-code").textContent, reads(rendered, "a")]).toEqual(["error", "ERR_UI_ADDRESS_UNRESOLVED", []]);
  });
});

describe("a listing on a timer", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = async (r: Rendered) => {
    await act(async () => vi.advanceTimersByTime(5000));
    await r.settle();
  };

  it("reads its loaded pages and the facet requests over its source again every interval, keeping the second page and each record's element", async () => {
    rendered = await show([filtersNode(appending({ reloadEvery: 5000 }), { fields: [filterField("status", "in", { values: "present" })] })]);
    await rendered.click(rendered.part("load-more"));
    const first = rendered.parts("table-row")[0];
    const before = rendered.requests.length;
    await tick(rendered);
    expect(rendered.requests.slice(before).sort()).toEqual(["GET /api/todos?limit=100&facet=status", "GET /api/todos?limit=2", "GET /api/todos?limit=2&cursor=Mg"]);
    expect([rendered.parts("table-row").length, rendered.parts("table-row")[0] === first]).toEqual([4, true]);
  });

  it("keeps what it drew when a timed read fails, the failure beside it, and tries again on the next tick", async () => {
    rendered = await show([appending({ reloadEvery: 5000 })]);
    const platform = globalThis.fetch;
    let failing = true;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      failing
        ? new Response(JSON.stringify({ type: "about:blank", title: "Unavailable", status: 503, code: "ERR_DOWN", detail: "Down." }), { status: 503 })
        : platform(input, init)) as typeof fetch;
    await tick(rendered);
    expect([cells(rendered, 0), rendered.part("error-code").textContent]).toEqual([["Write the plan", "Review the plan"], "ERR_DOWN"]);
    failing = false;
    await tick(rendered);
    expect([cells(rendered, 0).length, rendered.parts("error")]).toEqual([2, []]);
  });
});
