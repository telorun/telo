// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { dialogSurface, formNode, memoryState, rangeField, recordEditPage, recordQuery } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  localStorage.clear();
});

const people = [
  { id: "p1", name: "Ada", team: "red" },
  { id: "p2", name: "Alan", team: "red" },
  { id: "p3", name: "Grace", team: "blue" },
  { id: "p4", name: "Edsger", team: "blue" },
  { id: "p5", name: "Barbara", team: "blue" },
];

const source = (overrides: Record<string, unknown> = {}) => ({
  type: "collection",
  schema: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, team: { type: "string" } } },
  value: { root: "row", path: ["id"] },
  label: boundTo("row", "name"),
  basePath: "/api/people",
  filters: {},
  pageSize: 2,
  search: { type: "filter", property: "name", operator: "contains" },
  ...overrides,
});

const taskSchema = {
  type: "object",
  properties: {
    month: { type: "string", title: "Month", minLength: 7 },
    team: { type: "string", title: "Team" },
    owners: { type: "array", title: "Owners", items: { type: "string" } },
    watchers: { type: "array", title: "Watchers", items: { type: "string" } },
    period: { type: "object", title: "Period", properties: { from: { type: "string", format: "date" }, to: { type: "string", format: "date" } } },
  },
};

const input = (property: string, label: string) => ({ type: "input", property, label, control: "auto" });
const picker = (overrides: Record<string, unknown> = {}) => ({
  type: "picker",
  property: "watchers",
  label: "Watchers",
  options: source(),
  surface: dialogSurface,
  ...overrides,
});

/** A form showing `fields`, posted to /api/tasks and kept after it is saved. */
const form = (fields: Record<string, unknown>[], overrides: Record<string, unknown> = {}) =>
  formNode("/api/tasks", { schema: taskSchema, fields, state: memoryState(fields.map((field) => field.property as string)), afterSubmit: "keep", unsaved: "discard", ...overrides });

const show = (children: Record<string, unknown>[], answers?: Record<string, () => Response>, path = "/") =>
  render({ path, collections: { "/api/people": people }, answers, pages: { "/": { title: "Tasks", children: children as never } } });

const peopleRequests = () => rendered!.requests.filter((request) => request.startsWith("GET /api/people"));

describe("a picker", () => {
  it("reads one page per scroll to the end of its list, however often it is scrolled", async () => {
    rendered = await show([form([picker()])]);
    expect(peopleRequests()).toEqual([]);
    await rendered.click(rendered.part("picker-trigger"));
    expect(peopleRequests()).toEqual(["GET /api/people?limit=2"]);
    const list = rendered.part("picker-list");
    await act(async () => {
      for (let turn = 0; turn < 3; turn++) list.dispatchEvent(new Event("scroll"));
    });
    await rendered.settle();
    expect(peopleRequests()).toHaveLength(2);
    expect(rendered.parts("picker-option").map((option) => option.textContent)).toEqual(["Ada", "Alan", "Grace", "Edsger"]);
    await act(async () => list.dispatchEvent(new Event("scroll")));
    await rendered.settle();
    expect(peopleRequests()).toHaveLength(3);
  });

  it("discards the answer to an older search", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    rendered = await show([form([picker()])]);
    const platform = globalThis.fetch;
    globalThis.fetch = (async (request: RequestInfo | URL, init?: RequestInit) => {
      if (String(request).includes("name.contains=A")) await held;
      return platform(request, init);
    }) as typeof fetch;
    await rendered.click(rendered.part("picker-trigger"));
    const search = rendered.part("picker-search");
    await rendered.enter(search, "A");
    await rendered.commit(search, "enter");
    await rendered.enter(search, "Gr");
    await rendered.commit(search, "enter");
    expect(rendered.parts("picker-option").map((option) => option.textContent)).toEqual(["Grace"]);
    release();
    await rendered.settle();
    expect(rendered.parts("picker-option").map((option) => option.textContent)).toEqual(["Grace"]);
  });

  it("sends a text search as `search=`, and a written pair as `<property>.<operator>=`", async () => {
    rendered = await show([form([picker({ options: source({ search: { type: "text" } }) })])]);
    await rendered.click(rendered.part("picker-trigger"));
    const search = rendered.part("picker-search");
    await rendered.enter(search, "Al");
    await rendered.commit(search, "enter");
    expect(peopleRequests().at(-1)).toBe("GET /api/people?limit=2&search=Al");
    await rendered.enter(search, "Gr");
    await rendered.commit(search, "enter");
    expect(peopleRequests().at(-1)).toBe("GET /api/people?limit=2&search=Gr");
  });

  it("draws no search input over a source that searches nothing", async () => {
    rendered = await show([form([picker({ options: source({ search: undefined }) })])]);
    await rendered.click(rendered.part("picker-trigger"));
    expect(rendered.parts("picker-search")).toEqual([]);
    expect(rendered.parts("picker-option")).not.toEqual([]);
  });

  it.each([["options"], ["auto"]])("says why its options could not be read, under `control: %s`", async (control) => {
    const choice = { type: "choice", property: "owners", label: "Owners", control, options: source() };
    rendered = await show([form([choice])], { "/api/people": () => new Response(null, { status: 500 }) });
    expect(rendered.part("error-code").textContent).toBe("ERR_UI_REQUEST_FAILED");
  });

  it("reads its options again after a write under its path", async () => {
    const choice = { type: "choice", property: "owners", label: "Owners", control: "options", options: source({ pageSize: 10 }) };
    rendered = await show([form([choice]), form([input("team", "Team")], { record: { basePath: "/api/people", key: null, answer: taskSchema } })]);
    expect(peopleRequests()).toHaveLength(1);
    await rendered.click(rendered.parts("submit")[1]);
    expect(peopleRequests().length).toBeGreaterThan(1);
  });

  it("labels its chosen values again after a write under its path, while closed", async () => {
    const record = formNode("/api/tasks", {
      schema: taskSchema,
      record: { basePath: "/api/tasks", key: boundTo("params", "id"), answer: taskSchema },
      initialValues: boundTo("data"),
      fields: [picker()],
      state: memoryState(["watchers"]),
    });
    const writer = form([input("team", "Team")], { record: { basePath: "/api/people", key: null, answer: taskSchema } });
    const page = { title: "Record", children: [recordQuery([record], "/api/tasks", taskSchema), writer] };
    rendered = await render({
      path: "/tasks/1",
      collections: { "/api/people": people, "/api/tasks": [{ id: 1, text: "Plan", watchers: ["p1"] }] },
      pages: { "/tasks/{id}": page as never },
    });
    const lookups = () => peopleRequests().filter((request) => request.includes("id.in=p1"));
    expect(lookups()).toHaveLength(1);
    await rendered.click(rendered.parts("submit")[1]);
    expect(lookups()).toHaveLength(2);
  });

  it("labels the values an edited record holds with one lookup, and shows each", async () => {
    rendered = await render({
      path: "/tasks/1",
      collections: { "/api/people": people, "/api/tasks": [{ id: 1, text: "Plan", watchers: ["p1", "p3", "p5"] }] },
      pages: { "/tasks/{id}": recordEditPage("/api/tasks", taskSchema, { fields: [picker({ options: source({ pageSize: 25 }) })], state: memoryState(["watchers"]) }) },
    });
    expect(peopleRequests()).toEqual(["GET /api/people?limit=25&id.in=p1&id.in=p3&id.in=p5"]);
    expect(rendered.parts("picker-chosen").map((chosen) => chosen.textContent)).toEqual(["Ada", "Grace", "Barbara"]);
  });
});

describe("an option source under a mount", () => {
  it("reads its pages and labels chosen values under the mount", async () => {
    rendered = await render({
      path: "/tasks/1",
      prefix: "/admin",
      collections: { "/api/people": people, "/api/tasks": [{ id: 1, text: "Plan", watchers: ["p5"] }] },
      pages: { "/tasks/{id}": recordEditPage("/api/tasks", taskSchema, { fields: [picker()], state: memoryState(["watchers"]) }) },
    });
    await rendered.click(rendered.part("picker-trigger"));
    expect(rendered.requests.filter((request) => request.includes("/api/people"))).toEqual(["GET /admin/api/people?limit=2&id.in=p5", "GET /admin/api/people?limit=2"]);
    expect(rendered.parts("picker-chosen").map((chosen) => chosen.textContent)).toEqual(["Barbara"]);
  });
});

describe("an option source reading the form's values", () => {
  const owners = {
    type: "choice",
    property: "owners",
    label: "Owners",
    control: "options",
    options: source({ filters: { team: boundTo("values", "team") }, pageSize: 10 }),
  };

  it("reads nothing and offers nothing while a value it reads is absent", async () => {
    rendered = await show([form([input("team", "Team"), owners])]);
    expect(peopleRequests()).toEqual([]);
    expect(rendered.parts("option")).toEqual([]);
    await rendered.enter(rendered.part("input"), "red");
    expect(peopleRequests()).toEqual(["GET /api/people?limit=10&team=red"]);
    expect(rendered.parts("option").map((option) => option.textContent)).toEqual(["Ada", "Alan"]);
  });

  it("keeps the chosen values a changed filter still offers, and drops the rest", async () => {
    // A person of two teams: the fake reads one team per row, so the second is answered here.
    rendered = await show([form([input("team", "Team"), owners])]);
    const platform = globalThis.fetch;
    const answered: string[] = [];
    globalThis.fetch = (async (request: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(request), window.location.href);
      if (url.pathname === "/api/people") answered.push(`${url.pathname}${url.search}`);
      if (url.pathname === "/api/people" && url.searchParams.get("team") === "warm") {
        const ids = url.searchParams.getAll("id.in");
        const warm = [people[0], people[2]].filter((person) => ids.length === 0 || ids.includes(person.id));
        return new Response(JSON.stringify({ rows: warm, total: warm.length, next: null }), { headers: { "content-type": "application/json" } });
      }
      return platform(request, init);
    }) as typeof fetch;
    await rendered.enter(rendered.part("input"), "red");
    for (const option of rendered.parts("option")) await rendered.click(option);
    await rendered.enter(rendered.part("input"), "warm");
    expect(answered).toContain("/api/people?limit=10&team=warm&id.in=p1&id.in=p2");
    await rendered.click(rendered.part("submit"));
    expect(rendered.sent.at(-1)?.body).toEqual({ team: "warm", owners: ["p1"] });
  });
});

describe("a form's values", () => {
  it("are kept in the declared store and read back after a reload", async () => {
    const state = { key: "report", address: true, store: { type: "local" }, fields: ["month"] };
    const node = form([input("month", "Month")], { state });
    rendered = await show([node]);
    await rendered.enter(rendered.part("input"), "2026-05");
    expect(JSON.parse(localStorage.getItem("telo.ui:/:v:report")!)).toEqual({ v: 1, values: { month: "2026-05" } });
    expect(new URLSearchParams(window.location.search).get("_telo.v.report.month")).toBe('"2026-05"');
    rendered.unmount();
    rendered = await show([node]);
    expect((rendered.part("input") as HTMLInputElement).value).toBe("2026-05");
  });

  const keptUnder = (fields: string[]) => ({ key: "reviewer", address: false, store: { type: "local" }, fields });
  const values = () => rendered!.parts("input").map((each) => (each as HTMLInputElement).value);

  it("are one value per kept property across the entries sharing their key: what one enters, every other mounted follows", async () => {
    const entry = () => form([input("month", "Month")], { state: keptUnder(["month"]) });
    rendered = await show([entry(), entry()]);
    await rendered.enter(rendered.parts("input")[0], "2026-07");
    expect(values()).toEqual(["2026-07", "2026-07"]);
  });

  it("are merged into the store property by property: a narrower entry's write keeps a wider one's other property", async () => {
    const wide = form([input("month", "Month"), input("team", "Team")], { state: keptUnder(["month", "team"]) });
    const narrow = form([input("month", "Month")], { state: keptUnder(["month"]) });
    rendered = await show([wide, narrow]);
    await rendered.enter(rendered.parts("input")[1], "red");
    await rendered.enter(rendered.parts("input")[2], "2026-08");
    expect([JSON.parse(localStorage.getItem("telo.ui:/:v:reviewer")!), values()]).toEqual([{ v: 1, values: { team: "red", month: "2026-08" } }, ["2026-08", "red", "2026-08"]]);
  });
});

describe("live validation", () => {
  it("reports a field's own finding once it is touched, then the server's issue on that field", async () => {
    rendered = await show([form([input("month", "Month")])], {
      "/api/tasks": () =>
        new Response(JSON.stringify({ type: "about:blank", title: "Bad Request", status: 400, detail: "The request is not valid.", code: "ERR_INPUT_INVALID", data: { issues: [{ pointer: "/body/month", keyword: "pattern", params: { pattern: "^[0-9]{4}-[0-9]{2}$" } }] } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(rendered.parts("field-error")).toEqual([]);
    await rendered.enter(rendered.part("input"), "20");
    expect(rendered.part("field-error").textContent).toBe("Must be at least 7 characters");
    await rendered.enter(rendered.part("input"), "2026-05");
    expect(rendered.parts("field-error")).toEqual([]);
    await rendered.click(rendered.part("submit"));
    expect(rendered.part("field-error").textContent).toBe("Is not in the expected format");
  });

  it("holds a duration property, delivered as text in its grammar, to that grammar before submit", async () => {
    const pattern = "^[-+]?(0|(([0-9]+(\\.[0-9]*)?|\\.[0-9]+)(ns|us|µs|μs|ms|s|m|h|d|w))+)$";
    const schema = { type: "object", properties: { for: { type: "string", title: "For", pattern } } };
    rendered = await show([form([input("for", "For")], { schema, state: memoryState(["for"]) })]);
    await rendered.enter(rendered.part("input"), "5 minutes");
    expect(rendered.part("field-error").textContent).toBe("Is not in the expected format");
    await rendered.enter(rendered.part("input"), "5m");
    expect(rendered.parts("field-error")).toEqual([]);
  });

  it("lands an issue about a member of a property on the field entering it", async () => {
    const range = rangeField("period", { presets: null });
    rendered = await show([form([range])], {
      "/api/tasks": () =>
        new Response(JSON.stringify({ type: "about:blank", title: "Bad Request", status: 400, detail: "The request is not valid.", code: "ERR_INPUT_INVALID", data: { issues: [{ pointer: "/body/period/from", keyword: "format", params: { format: "date" } }] } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
    });
    await rendered.click(rendered.part("range-trigger"));
    await rendered.enter(rendered.part("date-range-from"), "2026-01-02");
    await rendered.enter(rendered.part("date-range-to"), "2026-01-01");
    await rendered.escape();
    await rendered.click(rendered.part("submit"));
    expect(rendered.part("field-error").textContent).toBe("Must not start after it ends");
    expect(rendered.requests.some((request) => request.startsWith("POST"))).toBe(false);
    await rendered.click(rendered.part("range-trigger"));
    await rendered.enter(rendered.part("date-range-to"), "2026-01-31");
    await rendered.escape();
    await rendered.click(rendered.part("submit"));
    expect(rendered.part("field-error").textContent).toBe("Is not a valid date");
    expect(rendered.parts("form-error")).toEqual([]);
  });
});

describe("a picker derived from a relation", () => {
  it("offers the related records from the relation's source and submits the chosen record's key", async () => {
    const postSchema = { type: "object", required: ["authorId"], properties: { title: { type: "string", title: "Title" }, authorId: { type: "integer", title: "Author" } } };
    const authorsSource = {
      type: "collection",
      schema: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } } },
      value: { root: "row", path: ["id"] },
      label: boundTo("row", "name"),
      basePath: "/api/authors",
      filters: {},
      pageSize: 25,
    };
    // As `ui` derives it for a bare property name with a presented relation.
    const derived = { type: "picker", property: "authorId", label: "Author", description: null, labels: [], options: authorsSource, surface: dialogSurface };
    const form = formNode("/api/posts", { schema: postSchema, fields: [input("title", "Title"), derived], state: memoryState(["title", "authorId"]) });
    rendered = await render({
      path: "/",
      collections: { "/api/posts": [], "/api/authors": [{ id: 1, name: "Ada" }, { id: 3, name: "Linus" }] },
      pages: { "/": { title: "Posts", children: [form] } },
    });
    await rendered.enter(rendered.part("input"), "On kernels");
    await rendered.click(rendered.part("picker-trigger"));
    expect(rendered.parts("picker-option").map((option) => option.textContent)).toEqual(["Ada", "Linus"]);
    await rendered.click(rendered.parts("picker-option")[1]);
    expect(rendered.part("picker-chosen").textContent).toBe("Linus");
    await rendered.click(rendered.part("submit"));
    expect(rendered.sent.at(-1)).toMatchObject({ request: "POST /api/posts", body: { title: "On kernels", authorId: 3 } });
  });
});
