import type { Binding } from "../src/browser/delegated.js";
import type { SpecNode } from "../src/browser/nodes.js";
import { uiText } from "./ui-texts.js";
import { boundTo, equalsTo } from "./delegated-support.js";

/** The row model the test pages are built over. */
export const todoSchema = {
  type: "object",
  required: ["text"],
  properties: {
    id: { type: "integer" },
    text: { type: "string", title: "Task", minLength: 2 },
    isDone: { type: "boolean", title: "Done" },
    priority: { type: "integer", title: "Priority", minimum: 1, maximum: 5 },
    status: { title: "Status", enum: ["open", "blocked", "done"] },
    dueOn: { type: "string", title: "Due", format: "date" },
    notes: { type: "string", title: "Notes", contentMediaType: "text/plain" },
  },
};

export const todos = [
  { id: 1, text: "Write the plan", isDone: true, priority: 2, status: "done", dueOn: "2026-10-01" },
  { id: 2, text: "Review the plan", isDone: false, priority: 1, status: "open", dueOn: "2026-10-07" },
  { id: 3, text: "Ship the renderer", isDone: false, priority: 3, status: "blocked", dueOn: "2026-10-09" },
  { id: 4, text: "Write the docs", isDone: false, priority: 2, status: "open", dueOn: "2026-10-12" },
  { id: 5, text: "Record the demo", isDone: false, priority: 5, status: "open", dueOn: "2026-10-15" },
];

const row = (...path: string[]) => boundTo("row", ...path);

/** A `list` node's column: `content` is what each of its cells draws, without its `type` a `value`. */
export const listColumn = (header: unknown, content: Record<string, unknown>, keys: Record<string, unknown> = {}) => ({ header, content: { type: "value", ...content }, ...keys });

/** An address as `ui` provides it: every member present; a literal path is a template. */
export const address = (path: string | Binding, pathParams: Record<string, unknown> = {}, queryParams: Record<string, unknown> = {}) => ({
  path: typeof path === "string" ? { value: path } : path,
  pathParams,
  queryParams,
});

/** A destination moving to an address, as `ui` provides a `Ui.Navigate`. */
export const navigateTo = (href: ReturnType<typeof address>) => ({ type: "navigate", href });

/** A destination opening a page over the current one, as `ui` provides a `Ui.OpenPage`: in a dialog that keeps the surface it is pressed in unless told. */
export const openPageAt = (href: ReturnType<typeof address>, surface: Record<string, unknown> = dialogSurface, keepsSurface = true) => ({ type: "openPage", href, surface, keepsSurface });

/** The properties of the test model a form enters. */
const todoProperties = ["text", "isDone", "priority", "status", "dueOn", "notes"];

/**
 * A form as `ui` provides it, every member present: by default one that creates
 * a record in `basePath` from nothing, closing once it is saved. `overrides` replace members.
 */
export const formNode = (basePath = "/api/todos", overrides: Record<string, unknown> = {}): SpecNode => ({
  type: "form",
  id: "Test/form",
  schema: todoSchema,
  record: { basePath, key: null, answer: (overrides.schema as Record<string, unknown> | undefined) ?? todoSchema },
  initialValues: null,
  unsaved: "confirm",
  afterSubmit: "close",
  fields: todoProperties.map((property) => ({
    type: "input",
    property,
    label: (todoSchema.properties as Record<string, { title?: string }>)[property].title ?? property,
    control: "auto",
  })),
  groups: [],
  state: memoryState(todoProperties),
  onSubmit: null,
  autosave: null,
  onSuccess: [],
  onFailure: [],
  clearAnswerOn: [],
  ...overrides,
});

/** The form that edits the record the page's query read: keyed by the page's `id` variable, starting from `data`. */
export const editFormNode = (basePath = "/api/todos", overrides: Record<string, unknown> = {}): SpecNode =>
  formNode(basePath, { record: { basePath, key: boundTo("params", "id"), answer: (overrides.schema as Record<string, unknown> | undefined) ?? todoSchema }, initialValues: boundTo("data"), ...overrides });

/** The edit page's read of one record: `/api/todos/{id}` by the page's `id`, drawing `content`. */
export const recordQuery = (content: SpecNode[], basePath = "/api/todos", schema: Record<string, unknown> = todoSchema): SpecNode => ({
  type: "query",
  query: {
    id: "record",
    schema,
    method: "GET",
    url: address(`${basePath}/{id}`, { id: boundTo("params", "id") }),
    input: null,
    query: {},
    form: null,
    reloadOn: [],
  },
  content,
  loading: [{ type: "text", text: "Loading…", style: "muted" }],
  failure: [defaultFailure],
  fill: false,
});

/** An edit page over `basePath`: the record read by the page's `id`, its form over `schema` with these members replaced. */
export const recordEditPage = (basePath: string, schema: Record<string, unknown>, form: Record<string, unknown>): { title: string; children: SpecNode[] } => ({
  title: "Record",
  children: [
    recordQuery(
      [formNode(basePath, { schema, record: { basePath, key: boundTo("params", "id"), answer: schema }, initialValues: boundTo("data"), ...form })],
      basePath,
      schema,
    ),
  ],
});

/**
 * The two pages a collection's records are written on: `/todos/new` holding a
 * form that creates, `/todos/{id}` reading the record and holding a form that
 * edits it. `create` and `edit` replace members of each form.
 */
export const recordPages = (create: Record<string, unknown> = {}, edit: Record<string, unknown> = {}): Record<string, { title?: string; query?: Record<string, unknown>; children: SpecNode[] }> => ({
  "/todos/new": { children: [formNode("/api/todos", create)] },
  "/todos/{id}": { children: [recordQuery([editFormNode("/api/todos", edit)])] },
});

/**
 * `recordPages` whose create page declares the `status` and `dueOn` query parameters and starts its form from them,
 * as a page does that a layout's create gesture proposes values to.
 */
export const prefilledPages = (create: Record<string, unknown> = {}): ReturnType<typeof recordPages> => {
  const pages = recordPages({ initialValues: boundTo("query"), ...create });
  return { ...pages, "/todos/new": { ...pages["/todos/new"], query: { status: { type: "string" }, dueOn: { type: "string" } } } };
};

/** A press whose destination opens a page in `surface`, named as `ui` names a listing's `create` and `edit`. */
export const pressOpening = (kind: "create" | "edit", surface: Record<string, unknown> = dialogSurface, keepsSurface = false, queryParams: Record<string, unknown> = {}): Record<string, unknown> => ({
  to: openPageAt(kind === "create" ? address("/todos/new", {}, queryParams) : address("/todos/{id}", { id: row("id") }, queryParams), surface, keepsSurface),
  label: uiText(kind),
});

/** The `create` and `edit` of a listing that open `recordPages` in these surfaces; `press` follows `edit`, as `ui` fills it. */
export const recordPresses = (surface: Record<string, unknown> = dialogSurface, editSurface: Record<string, unknown> = surface): Record<string, unknown> => {
  const edit = pressOpening("edit", editSurface);
  return { create: pressOpening("create", surface), edit, press: edit };
};

/** A record kept in memory: what a form without `state` carries. */
export const memoryState = (fields: string[]) => ({ address: false, store: { type: "memory" }, fields });

export const component = (name: string, props: Record<string, unknown> = {}): SpecNode => ({
  type: "component",
  module: { digest: "c".repeat(64), name: "components.js" },
  export: name,
  abi: "ui_react-1",
  external: ["react"],
  stylesheets: [{ digest: "c".repeat(64), name: "components.css" }],
  props,
});

export const dialogSurface = { type: "dialog", size: "md", modal: true, dismiss: { escape: true, outside: true, closeButton: true } };

/** The columns of the test listing's table. */
export const todoColumns = [
  { header: "Task", value: row("text"), sort: "text", present: { type: "string" }, labels: [] },
  { header: "Priority", value: row("priority"), sort: "priority", present: { type: "integer" }, labels: [], style: { by: row("priority"), cases: { "1": "danger" }, default: "strong" } },
  { header: "Due", value: row("dueOn"), sort: "dueOn", present: { type: "string", format: "date" }, labels: [] },
  { type: "component", header: "State", cell: component("StatusPill", { done: row("isDone") }), labels: [] },
];

/**
 * A listing as `ui` provides it, drawn as a table: every member it fills
 * filled. `columns` is laid into the table layout, and `layout` replaces it.
 */
export const listingNode = ({ columns = todoColumns, layout, ...overrides }: Record<string, any> = {}): SpecNode => ({
  type: "listing",
  schema: todoSchema,
  update: todoSchema,
  basePath: "/api/todos",
  key: "id",
  query: {},
  pageSize: 2,
  paging: "pages",
  sort: { sortable: ["text", "priority", "dueOn"], initial: null },
  show: { count: true },
  rowStyle: { by: row("isDone"), cases: { true: "muted" } },
  create: pressOpening("create"),
  edit: pressOpening("edit"),
  delete: { onSuccess: [], onFailure: [] },
  rowActions: [],
  rowActionsDisplay: "auto",
  relations: {},
  empty: { type: "text", text: uiText("noRows") },
  layout: layout ?? { type: "table", columns, reads: {} },
  press: null,
  form: null,
  ...overrides,
});

/** One filter of a bar, over the test model: neither pinned nor given a control unless told. */
export const filterField = (property: keyof typeof todoSchema.properties, operator: string, more: Record<string, unknown> = {}) => ({
  type: "value",
  property,
  operator,
  label: (todoSchema.properties[property] as { title?: string }).title ?? property,
  schema: todoSchema.properties[property],
  pinned: false,
  control: "auto",
  values: "all",
  ...more,
});

/** A set of date range presets as `ui` delivers it: every default filled, kept in memory unless told. */
export const rangePresets = (overrides: Record<string, unknown> = {}) => ({
  items: [
    { name: "today", label: "Today", from: { period: "day", offset: 0 }, to: { period: "day", offset: 0 } },
    { name: "thisWeek", label: "This week", from: { period: "week", offset: 0 }, to: { period: "week", offset: 0 } },
    { name: "thisMonth", label: "This month", from: { period: "month", offset: 0 }, to: { period: "month", offset: 0 } },
    { name: "lastMonth", label: "Last month", from: { period: "month", offset: -1 }, to: { period: "month", offset: -1 } },
    { name: "allTime", label: "All time", from: null, to: null },
  ],
  default: null,
  initialPins: ["today", "thisWeek", "thisMonth"],
  weekStart: "monday",
  state: null,
  ...overrides,
});

/** Where a range opens when its entry names no surface, as `ui` fills it. */
export const rangeSurface = {
  type: "popover",
  side: "bottom",
  align: "start",
  dismiss: { escape: true, outside: true },
  compact: { type: "drawer", side: "bottom", size: "md", modal: true, dismiss: { escape: true, outside: true, closeButton: true } },
};

/** What a range filter and a range field share, as `ui` fills them. */
const rangeEntry = { presets: rangePresets(), default: null, weekNumbers: false, surface: rangeSurface };

/** A date range field over `property`, an object of `from` and `to`. */
export const rangeField = (property: string, overrides: Record<string, unknown> = {}) => ({
  type: "dateRange",
  property,
  label: "Period",
  description: null,
  labels: [],
  ...rangeEntry,
  ...overrides,
});

/** A date range filter of a bar: over the test model's `dueOn`, a `date`, unless told. */
export const rangeFilter = (overrides: Record<string, unknown> = {}) => ({
  type: "dateRange",
  property: "dueOn",
  label: "Due",
  schema: todoSchema.properties.dueOn,
  format: "date",
  pinned: false,
  ...rangeEntry,
  ...overrides,
});

/** What a placement that draws controls carries beside its own members. */
export const display = { show: "all", controls: "direct", summary: "none" } as const;

/** A filter bar with the policy a bar that declares none carries. */
export const filtersNode = (content: SpecNode, overrides: Record<string, unknown> = {}): SpecNode => ({
  type: "filters",
  basePath: "/api/todos",
  fields: [
    filterField("text", "contains"),
    filterField("isDone", "eq"),
    filterField("status", "in"),
    filterField("priority", "gte"),
    filterField("dueOn", "gte"),
    filterField("dueOn", "lte"),
  ],
  content,
  placement: { type: "above", ...display },
  apply: "commit",
  state: { address: false, store: { type: "memory" }, fields: Object.keys(todoSchema.properties) },
  presets: [],
  ...overrides,
});

/** The input model of the test action: a scalar of each kind a list is made of, and both lists. */
export const reportSchema = {
  type: "object",
  required: ["month"],
  properties: {
    month: { type: "string", title: "Month", pattern: "^[0-9]{4}-[0-9]{2}$" },
    copies: { type: "integer", title: "Copies", minimum: 1 },
    formats: { type: "array", title: "Formats", items: { enum: ["pdf", "csv"] } },
    recipients: { type: "array", title: "Recipients", items: { type: "string", minLength: 3 } },
  },
};

const result = (...path: string[]) => boundTo("result", ...path);

/** What `ui` fills a left-out `failure` tree with: the error's code and message. */
export const defaultFailure = {
  type: "stack",
  style: "danger",
  children: [
    { type: "value", value: boundTo("error", "code"), present: { type: "string" }, style: "strong" },
    { type: "value", value: boundTo("error", "message"), present: { type: "string" } },
  ],
};

/** A mutation as `ui` provides it, every member present. */
export const mutationSpec = (path: string, schema: Record<string, unknown>, overrides: Record<string, unknown> = {}) => ({
  id: `${(overrides.method as string | undefined) ?? "POST"} ${path}`,
  schema,
  method: "POST",
  url: address(path),
  consumed: [],
  invalidates: [],
  ...overrides,
});

const MUTATION_MEMBERS = ["id", "answer", "method", "url", "consumed", "invalidates"];

/**
 * A call as `ui` provides it, every member it fills filled: of the mutation at
 * `path` over `schema`. The members of the mutation (`method`, `url`,
 * `consumed`, `invalidates`, `answer`, `id`) go to it; every
 * other override replaces a member of the call.
 */
export const call = (path: string, label: string | null, schema: Record<string, unknown>, overrides: Record<string, unknown> = {}): Record<string, any> => {
  const mutation = Object.fromEntries(Object.entries(overrides).filter(([name]) => MUTATION_MEMBERS.includes(name)));
  const rest = Object.fromEntries(Object.entries(overrides).filter(([name]) => !MUTATION_MEMBERS.includes(name)));
  return {
    mutation: mutationSpec(path, schema, mutation),
    inputs: {},
    ...(label === null ? {} : { label }),
    prompt: null,
    onSuccess: [],
    onFailure: [],
    failure: defaultFailure,
    ...rest,
  };
};

/** A `button` node holding `action`, drawn as text. */
export const buttonOf = (action: Record<string, unknown>, more: Record<string, unknown> = {}): SpecNode => ({ type: "button", action, button: { type: "text", size: "md" }, fill: false, ...more });

/** Each member of a record as a literal binding. */
export const literals = (record: Record<string, unknown>): Record<string, { value: unknown }> => Object.fromEntries(Object.entries(record).map(([name, value]) => [name, { value }]));

/** The prompt `ui` gives a call: a field per property it asks for, over their part of the input model. */
export const promptOf = (schema: Record<string, any>, properties: string[]) => ({
  schema: {
    type: "object",
    required: ((schema.required ?? []) as string[]).filter((name) => properties.includes(name)),
    properties: Object.fromEntries(properties.map((name) => [name, schema.properties[name]])),
  },
  fields: properties.map((property) => ({ type: "input", property, label: schema.properties[property].title ?? property, control: "auto" })),
  groups: [],
});

/** What a call that draws the files of its answer, then its totals, draws. */
export const reportResult = (): SpecNode => ({
  type: "stack",
  children: [
    {
      type: "list",
      heading: "Files",
      rows: result("files"),
      columns: [
        listColumn("File", { value: row("name"), present: { type: "string" } }),
        listColumn("Download", { value: row("url"), present: { type: "string", format: "uri-reference" } }),
        listColumn("Month", { value: result("month"), present: { type: "string" } }),
        listColumn("Kind", { value: { value: "report" } }),
      ],
    },
    { type: "list", rows: result("totals"), columns: [listColumn("Made", { value: row("at"), present: { type: "string", format: "date" } })] },
  ],
});

/** A form entering the report model's properties, posted to `/api/reports`, kept after it is saved. */
export const reportForm = (overrides: Record<string, unknown> = {}): SpecNode =>
  formNode("/api/reports", {
    schema: reportSchema,
    fields: Object.entries(reportSchema.properties).map(([property, { title }]) => ({ type: "input", property, label: title, control: "auto" })),
    state: memoryState(Object.keys(reportSchema.properties)),
    afterSubmit: "keep",
    ...overrides,
  });

/** The record of the test reader: who is signed in, and their files. */
export const accountSchema = {
  type: "object",
  required: ["authorized"],
  properties: {
    authorized: { type: "boolean" },
    email: { type: "string" },
    files: { type: "array", items: { type: "object", properties: { name: { type: "string" }, url: { type: "string", format: "uri-reference" } } } },
  },
};

const data = (...path: string[]) => boundTo("data", ...path);

/** A query as `ui` provides it, every member present: the account at `/api/account`, read by `GET`. */
export const querySpec = (overrides: Record<string, unknown> = {}) => ({
  id: "account",
  schema: accountSchema,
  method: "GET",
  url: address("/api/account"),
  input: null,
  query: {},
  form: null,
  reloadOn: [],
  ...overrides,
});

/** A query node over `/api/account`: the email and the files while signed in,
 *  a banner otherwise; defaults for its loading and failure lists. `query`
 *  overrides members of the query it draws. */
export const queryNode = (overrides: Record<string, unknown> = {}, query: Record<string, unknown> = {}): SpecNode => ({
  type: "query",
  query: querySpec(query),
  content: [
    {
      type: "stack",
      children: [
        { type: "value", value: data("email"), present: { type: "string" }, visible: data("authorized") },
        {
          type: "list",
          heading: "Files",
          rows: data("files"),
          columns: [listColumn("Name", { value: row("name"), present: { type: "string" } })],
          visible: data("authorized"),
        },
        { type: "text", text: "Sign in first.", visible: equalsTo(data("authorized"), false) },
      ],
    },
  ],
  loading: [{ type: "text", text: "Loading…", style: "muted" }],
  failure: [defaultFailure],
  fill: false,
  ...overrides,
});

/** A plan review's comment on an item of a revision: the person enters who and what. */
export const commentSchema = {
  type: "object",
  required: ["id", "revision", "author", "body"],
  properties: {
    id: { type: "string" },
    revision: { type: "integer" },
    item: { type: "string" },
    author: { type: "string", title: "Your name", minLength: 1 },
    body: { type: "string", title: "Comment", minLength: 1 },
  },
};

/** A plan review's decision on a revision. */
export const decisionSchema = {
  type: "object",
  required: ["id", "decision", "revision", "author"],
  properties: {
    id: { type: "string" },
    decision: { enum: ["approve", "request_changes"] },
    revision: { type: "integer" },
    author: { type: "string", title: "Your name", minLength: 1 },
    note: { type: "string", title: "Note", minLength: 1 },
  },
};

/** The `Aside` shape a split view and a page layout hold, every member present. */
export const asideOf = (content: SpecNode, overrides: Record<string, unknown> = {}) => ({
  side: "start",
  size: "md",
  frame: "flush",
  toggle: { type: "text" },
  label: "Shortcuts",
  collapse: null,
  compact: { type: "drawer", side: "start", size: "md", modal: true, dismiss: { escape: true, outside: true, closeButton: true } },
  actions: [],
  content,
  ...overrides,
});
