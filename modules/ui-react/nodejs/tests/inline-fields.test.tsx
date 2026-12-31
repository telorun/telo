// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, wireText, type Rendered } from "./harness.js";
import { boundTo, equalsTo } from "./delegated-support.js";
import { address, editFormNode, listingNode, pressOpening, queryNode, recordPages, recordQuery, todoSchema } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const row = (...path: string[]) => boundTo("row", ...path);
const rows = [
  { id: 1, text: "Write the plan", isDone: false, priority: 2, dueOn: "2026-10-01", notes: "first" },
  { id: 2, text: "Review the plan", isDone: false, priority: 1, dueOn: "2026-10-07", notes: "second" },
  { id: 3, text: "Ship the renderer", isDone: false, priority: 3, dueOn: "2026-10-09", notes: "third" },
];
/** The list shape: what the listing selects, with no `notes` and no bounds on `priority`; the update shape, `todoSchema`, holds them. */
const { notes: _notes, ...listed } = todoSchema.properties;
const schema = { ...todoSchema, properties: { ...listed, priority: { type: "integer", title: "Priority" } } };

/** An inline field as `ui` provides it: its label from the update shape, its control as named. */
const field = (property: string, title: string, control = "auto", more: Record<string, unknown> = {}) => ({
  type: "input",
  property,
  label: wireText(title),
  description: null,
  labels: [],
  control,
  ...more,
});
/** A column whose cell is an inline field; its value and labels draw the text where the field is not shown. */
const column = (property: string, title: string, entry: Record<string, unknown>, present: Record<string, unknown> = {}) => ({
  type: "field",
  header: title,
  value: row(property),
  present: { type: "string", ...present },
  labels: [],
  field: entry,
});
const table = (columns: unknown[], overrides: Record<string, unknown> = {}) => listingNode({ schema, columns, pageSize: 5, create: null, edit: null, delete: false, ...overrides });
const record = (layout: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
  listingNode({ schema, pageSize: 5, create: null, edit: null, delete: false, rowStyle: undefined, layout: { content: { type: "value", value: row("text"), present: { type: "string" } }, reads: {}, ...layout }, ...overrides });
const show = (children: unknown[], more: Record<string, unknown> = {}) =>
  render({ path: "/", required: ["text"], collections: { "/api/todos": rows }, pages: { "/": { title: "Todos", children: children as never }, ...recordPages() }, ...more });
const boxes = () => [...document.querySelectorAll<HTMLElement>('[data-telo-part="row-field"] [role="checkbox"]')];
const patches = (r: Rendered) => r.requests.filter((request) => request.startsWith("PATCH"));
const listReads = (r: Rendered) => r.requests.filter((request) => request.startsWith("GET /api/todos?"));
const stored = async (id: number) => (await fetch(`/api/todos/${id}`)).json();
const doneColumn = column("isDone", "Done", field("isDone", "Done"), { type: "boolean" });

describe("an inline field in a table", () => {
  it("draws a control per row named by the field's label, and sends one merge patch of its property when ticked", async () => {
    rendered = await show([table([doneColumn])]);
    expect(boxes().map((box) => box.getAttribute("aria-label"))).toEqual(["Done", "Done", "Done"]);
    const before = listReads(rendered).length;
    await rendered.click(boxes()[1]);
    const sent = rendered.sent.filter((each) => each.request.startsWith("PATCH"));
    expect([patches(rendered), sent.map((each) => [each.contentType, each.body])]).toEqual([["PATCH /api/todos/2"], [["application/merge-patch+json", { isDone: true }]]]);
    expect(rendered.requests.filter((request) => request === "GET /api/todos/2")).toEqual([]);
    expect(listReads(rendered).length).toBeGreaterThan(before);
    expect(boxes().map((box) => box.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
  });

  it("leaves what the list shape does not select on the record", async () => {
    rendered = await show([table([doneColumn])]);
    await rendered.click(boxes()[0]);
    expect(await stored(1)).toMatchObject({ isDone: true, notes: "first" });
  });

  it("draws the value as text for a row whose condition does not hold", async () => {
    const guarded = column("priority", "Priority", field("priority", "Priority", "auto", { visible: equalsTo(boundTo("values", "isDone"), false) }), { type: "integer" });
    rendered = await show([table([guarded])], { collections: { "/api/todos": [{ ...rows[0], isDone: true }, rows[1]] } });
    const cells = rendered.parts("table-row").map((each) => [each.querySelectorAll('[data-telo-part="row-field"]').length, each.querySelector('[data-telo-part="table-cell"]')?.textContent]);
    expect(cells).toEqual([
      [0, "2"],
      [1, ""],
    ]);
  });
});

describe("what an inline field sends, and when", () => {
  it("sends a text input on Enter and not on each keystroke, and Escape gives the text up", async () => {
    rendered = await show([table([column("dueOn", "Due", field("dueOn", "Due"), { format: "date" })])]);
    const input = () => rendered!.parts("row-field")[0].querySelector("input") as HTMLInputElement;
    await rendered.enter(input(), "2026-11-01");
    expect(patches(rendered)).toEqual([]);
    await rendered.commit(input(), "enter");
    expect([patches(rendered), rendered.sent.at(-1)?.body]).toEqual([["PATCH /api/todos/1"], { dueOn: "2026-11-01" }]);
    await rendered.enter(input(), "2026-12-24");
    await rendered.focus(input());
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await rendered.commit(input(), "blur");
    expect([patches(rendered).length, input().value]).toEqual([1, "2026-11-01"]);
  });

  it("sends a slider once, when it is let go", async () => {
    rendered = await show([table([column("priority", "Priority", field("priority", "Priority", "slider"), { type: "integer" })])]);
    const slider = rendered.parts("row-field")[0].querySelector('[role="slider"]') as HTMLElement;
    expect(["aria-valuemin", "aria-valuemax"].map((name) => slider.getAttribute(name))).toEqual(["1", "5"]);
    await act(async () => {
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    await rendered.settle();
    expect([patches(rendered), rendered.sent.at(-1)?.body]).toEqual([["PATCH /api/todos/1"], { priority: 3 }]);
  });

  it("keeps the focus and carries aria-busy while a write is pending, and never disables the control", async () => {
    rendered = await show([table([doneColumn])]);
    let answer: () => void = () => {};
    rendered.answer("/api/todos/1", ({ method }) => (method === "PATCH" ? new Promise<Response>((resolve) => (answer = () => resolve(json({ ...rows[0], isDone: true })))) : json(rows[0])));
    const box = boxes()[0];
    await rendered.focus(box);
    await rendered.click(box);
    const pending = rendered.parts("row-field")[0];
    expect([pending.getAttribute("aria-busy"), pending.getAttribute("data-pending"), document.activeElement === box, box.hasAttribute("disabled"), box.hasAttribute("aria-disabled"), box.getAttribute("aria-checked")]).toEqual(["true", "true", true, false, false, "true"]);
    answer();
    await rendered.settle();
    expect([rendered.parts("row-field")[0].getAttribute("aria-busy"), rendered.parts("row-field")[0].getAttribute("data-pending")]).toEqual([null, null]);
  });
});

describe("an inline field whose write is refused", () => {
  it("reverts and draws the issue naming its property on the control", async () => {
    rendered = await show([table([column("dueOn", "Due", field("dueOn", "Due"), { format: "date" })])]);
    rendered.answer("/api/todos/1", () =>
      json({ type: "about:blank", title: "Bad Request", status: 400, detail: "The request is not valid.", code: "ERR_INPUT_INVALID", data: { issues: [{ pointer: "/body/dueOn", keyword: "format", params: { format: "date" } }] } }, 400),
    );
    const input = () => rendered!.parts("row-field")[0].querySelector("input") as HTMLInputElement;
    await rendered.enter(input(), "tomorrow");
    await rendered.commit(input(), "enter");
    expect([input().value, rendered.parts("row-field")[0].getAttribute("data-invalid"), rendered.parts("field-error").length]).toEqual(["2026-10-01", "true", 1]);
  });

  it("reverts and draws the row's failure for a 500", async () => {
    rendered = await show([table([doneColumn])]);
    rendered.answer("/api/todos/1", ({ method }) => (method === "PATCH" ? json({ type: "about:blank", title: "Error", status: 500, detail: "It broke.", code: "ERR_BROKEN" }, 500) : json(rows[0])));
    await rendered.click(boxes()[0]);
    expect([boxes()[0].getAttribute("aria-checked"), rendered.part("mutation-failure").textContent]).toEqual(["false", expect.stringContaining("ERR_BROKEN")]);
  });

  it("shows the refusal of a tick and not the untick dropped behind it, and sends the tick alone", async () => {
    rendered = await show([table([doneColumn])]);
    let refuse: () => void = () => {};
    rendered.answer("/api/todos/1", ({ method }) =>
      method === "PATCH" ? new Promise<Response>((resolve) => (refuse = () => resolve(json({ type: "about:blank", title: "Bad Request", status: 400, code: "ERR_INPUT_INVALID", data: { issues: [{ pointer: "/body/isDone", keyword: "type", params: { type: "boolean" } }] } }, 400)))) : json(rows[0]),
    );
    await rendered.click(boxes()[0]);
    await rendered.click(boxes()[0]);
    refuse();
    await rendered.settle();
    expect([patches(rendered), boxes()[0].getAttribute("aria-checked"), rendered.parts("row-field")[0].getAttribute("data-invalid"), rendered.parts("field-error").length]).toEqual([["PATCH /api/todos/1"], "false", "true", 1]);
  });
});

describe("inline fields in a record", () => {
  it("draw in row-fields before the row actions, outside the menu the actions fold into", async () => {
    rendered = await show([record({ type: "cards", size: "md", fields: [field("isDone", "Done")] }, { rowActionsDisplay: "menu", edit: pressOpening("edit") })]);
    const card = rendered.parts("card-item")[0];
    const parts = [...card.querySelectorAll('[data-telo-part="row-fields"], [data-telo-part="row-actions"]')].map((each) => each.getAttribute("data-telo-part"));
    expect([parts, card.querySelector('[data-telo-part="row-actions"] [data-telo-part="row-field"]')]).toEqual([["row-fields", "row-actions"], null]);
    expect(card.querySelectorAll('[data-telo-part="row-fields"] [role="checkbox"]')).toHaveLength(1);
  });

  it("leave out a field whose condition does not hold", async () => {
    const guarded = field("priority", "Priority", "slider", { visible: equalsTo(boundTo("values", "isDone"), true) });
    rendered = await show([record({ type: "list", fields: [guarded, field("isDone", "Done")] })], { collections: { "/api/todos": [{ ...rows[0], isDone: true }, rows[1]] } });
    expect(rendered.parts("list-item").map((item) => item.querySelectorAll('[data-telo-part="row-field"]').length)).toEqual([2, 1]);
  });
});

describe("an inline field beside the record's page", () => {
  const panel = () => queryNode({}, { id: "panel", url: { path: { value: "/api/todos/2" }, pathParams: {}, queryParams: {} }, schema: todoSchema });
  const reading = () => ({ ...panel(), content: [{ type: "value", value: boundTo("data", "text"), present: { type: "string" } }] });

  it("sends the second of two edits with the first answer's ETag", async () => {
    rendered = await show([record({ type: "list", fields: [field("isDone", "Done"), field("priority", "Priority", "slider")] }), reading()]);
    const before = rendered.exchanges.length;
    const item = rendered.parts("list-item")[1];
    await rendered.click(item.querySelector('[role="checkbox"]') as HTMLElement);
    await act(async () => {
      (item.querySelector('[role="slider"]') as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    await rendered.settle();
    const writes = rendered.exchanges.slice(before).filter((each) => each.request === "PATCH /api/todos/2");
    expect([writes.length, writes[1].ifMatch === writes[0].etag, writes[0].etag !== null]).toEqual([2, true, true]);
  });

  it("leaves the server unticked after a tick and an untick within a round trip", async () => {
    rendered = await show([record({ type: "list", fields: [field("isDone", "Done")] })]);
    const box = () => rendered!.parts("list-item")[1].querySelector('[role="checkbox"]') as HTMLElement;
    let answers: (() => void)[] = [];
    const server = rendered;
    server.answer("/api/todos/2", async ({ method, init }) => {
      if (method !== "PATCH") return json(rows[1]);
      await new Promise<void>((resolve) => answers.push(resolve));
      return json({ ...rows[1], ...JSON.parse(String(init?.body)) });
    });
    await rendered.click(box());
    await rendered.click(box());
    expect(patches(rendered)).toEqual(["PATCH /api/todos/2"]);
    answers.shift()?.();
    await rendered.settle();
    answers.shift()?.();
    await rendered.settle();
    expect([patches(rendered), box().getAttribute("aria-checked")]).toEqual([["PATCH /api/todos/2", "PATCH /api/todos/2"], "false"]);
  });

  it("reverts a refused precondition, reads the page and the listing again, and sends the next tick with the page's new ETag", async () => {
    rendered = await show([record({ type: "list", fields: [field("isDone", "Done")] }), reading()]);
    const edit = rendered.parts("list-item")[1].querySelector('[role="checkbox"]') as HTMLElement;
    await fetch("/api/todos/2", { method: "PATCH", body: JSON.stringify({ text: "Changed elsewhere" }) });
    const reads = () => rendered!.requests.filter((request) => request === "GET /api/todos/2").length;
    const [pageReads, listing] = [reads(), listReads(rendered).length];
    await rendered.click(edit);
    expect([rendered.parts("list-item")[1].querySelector('[role="checkbox"]')?.getAttribute("aria-checked"), reads() > pageReads, listReads(rendered).length > listing, rendered.parts("mutation-failure").length]).toEqual(["false", true, true, 1]);
    await rendered.click(rendered.parts("list-item")[1].querySelector('[role="checkbox"]') as HTMLElement);
    expect(rendered.parts("list-item")[1].querySelector('[role="checkbox"]')?.getAttribute("aria-checked")).toBe("true");
  });
});

describe("an inline field with more than ten pages loaded", () => {
  const many = Array.from({ length: 13 }, (_, index) => ({ id: index + 1, text: `Task ${index + 1}`, isDone: false, priority: 1 }));
  const twelve = async (answer: (body: Record<string, unknown>) => Response) => {
    rendered = await show([table([doneColumn], { paging: "more", pageSize: 1, rowStyle: undefined })], { collections: { "/api/todos": many } });
    for (let page = 1; page < 12; page++) await rendered.click(rendered.part("load-more"));
    rendered.answer("/api/todos/12", ({ method, init }) => (method === "PATCH" ? answer(JSON.parse(String(init?.body))) : json(many[11])));
    await rendered.click(boxes()[11]);
    return boxes()[11].getAttribute("aria-checked");
  };

  it("shows the value the write's answer holds on the edited row", async () => {
    expect(await twelve(() => json({ ...many[11], isDone: false }))).toBe("false");
  });

  it("keeps the entered value where the write is answered with no record", async () => {
    expect(await twelve(() => new Response(null, { status: 204 }))).toBe("true");
  });
});

describe("an inline field over an option source", () => {
  it("draws the option's label as text for a row whose condition does not hold", async () => {
    const people = { type: "collection", schema: { type: "object" }, value: { root: "row", path: ["id"] }, label: row("text"), basePath: "/api/todos", filters: {}, pageSize: 25 };
    const picked = { type: "choice", property: "priority", label: wireText("Person"), description: null, labels: [], control: "auto", options: people, visible: equalsTo(boundTo("values", "isDone"), true) };
    rendered = await show([table([column("priority", "Person", picked, { type: "integer" })])]);
    expect(rendered.parts("table-row")[0].querySelector('[data-telo-part="table-cell"]')?.textContent).toBe("Review the plan");
  });
});

describe("an inline field beside the record's edit form", () => {
  it("moves the form to the ticked value, and a save sends only what the viewer changed with the latest ETag", async () => {
    const page = recordQuery([editFormNode("/api/todos", { record: { basePath: "/api/todos", key: { value: 2 }, answer: todoSchema } })]);
    const form = { ...page, query: { ...page.query, url: address("/api/todos/2") } };
    rendered = await show([table([doneColumn]), form]);
    const before = rendered.exchanges.length;
    await rendered.click(boxes()[1]);
    const ticked = rendered.part("form").querySelector('[role="checkbox"]');
    expect(ticked?.getAttribute("aria-checked")).toBe("true");
    await rendered.enter(rendered.part("form").querySelector("input") as HTMLInputElement, "Review the plan again");
    await rendered.click(rendered.part("submit"));
    const [inline, save] = rendered.exchanges.slice(before).filter((each) => each.request === "PATCH /api/todos/2");
    expect([rendered.sent.at(-1)?.body, save.ifMatch === inline.etag, inline.etag !== null]).toEqual([{ text: "Review the plan again" }, true, true]);
  });
});

describe("an inline object field and key-value field", () => {
  const nestedRows = [{ id: 1, text: "Write the plan", isDone: false, address: { city: "Oslo", zip: "0150" }, labels: { a: "one", b: "two" } }];
  /** The list shape declares no bound on the city; the update shape, which an inline field writes through, requires two characters. */
  const nestedSchema = {
    ...schema,
    properties: {
      ...schema.properties,
      address: { type: "object", title: "Address", properties: { street: { type: "string", title: "Street" }, city: { type: "string", title: "City" }, zip: { type: "string", title: "Zip" } } },
      labels: { type: "object", title: "Labels", additionalProperties: { type: "string" } },
    },
  };
  const nestedUpdate = {
    ...nestedSchema,
    properties: { ...nestedSchema.properties, address: { ...nestedSchema.properties.address, properties: { ...nestedSchema.properties.address.properties, city: { type: "string", title: "City", minLength: 2 } } } },
  };
  const member = (property: string, title: string, extra: Record<string, unknown> = {}) => ({ property, title: wireText(title), labels: [], ...extra });
  const address_ = {
    type: "object",
    property: "address",
    label: wireText("Address"),
    description: null,
    labels: [],
    model: nestedUpdate.properties.address,
    fields: [field("city", "City"), field("zip", "Zip")],
    groups: [],
    present: { type: "object", members: [member("city", "City"), member("zip", "Zip")], additionalProperties: null },
  };
  const labels_ = {
    type: "keyValue",
    property: "labels",
    label: wireText("Labels"),
    description: null,
    labels: [],
    control: "auto",
    present: { type: "object", members: [], additionalProperties: { labels: [] } },
  };
  const showNested = (entry: Record<string, unknown>, held: Record<string, unknown>[] = nestedRows, more: Record<string, unknown> = {}) =>
    show([table([column("text", "Task", { ...entry })].map((each) => ({ ...each, value: row(String(entry.property)) })), { schema: nestedSchema, update: nestedUpdate })], { collections: { "/api/todos": held }, ...more });
  const trigger = () => rendered!.part("row-field-trigger");
  const edited = (r: Rendered) => r.sent.filter((each) => each.request.startsWith("PATCH")).map((each) => [each.contentType, each.body]);

  it("draws the property as text on a button, opens the field in a popover, and sends the nested merge patch when it closes", async () => {
    rendered = await showNested(address_);
    expect(trigger().textContent).toBe("City: Oslo, Zip: 0150");
    await rendered.click(trigger());
    await rendered.enter(rendered.part("surface").querySelector("input") as HTMLInputElement, "Bergen");
    expect(patches(rendered)).toEqual([]);
    await rendered.click(trigger());
    expect(edited(rendered)).toEqual([["application/merge-patch+json", { address: { city: "Bergen" } }]]);
    expect(rendered.parts("field")).toEqual([]);
    expect((await stored(1)).address).toEqual({ city: "Bergen", zip: "0150" });
  });

  it("writes nothing for a member changed and put back, and names a changed one alone, never a member no nested field enters", async () => {
    rendered = await showNested(address_, [{ ...nestedRows[0], address: { city: "Oslo", zip: "0150", region: "East" } }]);
    const city = () => rendered!.part("surface").querySelector("input") as HTMLInputElement;
    await rendered.click(trigger());
    for (const typed of ["Bergen", "Oslo"]) await rendered.enter(city(), typed);
    await rendered.click(trigger());
    expect(patches(rendered)).toEqual([]);
    await rendered.click(trigger());
    await rendered.enter(city(), "Bergen");
    await rendered.click(trigger());
    expect(edited(rendered)).toEqual([["application/merge-patch+json", { address: { city: "Bergen" } }]]);
  });

  it("draws each member's title and value in the order declared, and names the button by the label then its text", async () => {
    const withStreet = { ...address_, fields: [field("street", "Street"), ...address_.fields], present: { ...address_.present, members: [member("street", "Street"), member("city", "City")] } };
    rendered = await showNested(withStreet, [{ ...nestedRows[0], address: { city: "Oslo", street: "Main 1" } }]);
    const button = trigger();
    const name = button.getAttribute("aria-labelledby")!.split(" ").map((id) => document.getElementById(id)!.textContent).join(" ");
    expect([button.textContent, name]).toEqual(["Street: Main 1, City: Oslo", "Address Street: Main 1, City: Oslo"]);
  });

  it("shows the label alone, and names the button by it, where no member holds a value", async () => {
    rendered = await showNested(address_, [{ ...nestedRows[0], address: { city: null, zip: null } }]);
    expect([trigger().textContent, trigger().getAttribute("aria-labelledby")]).toEqual(["Address", null]);
  });

  it("draws a map's three first entries by key in code point order, and counts the rest, whatever order they arrive in", async () => {
    rendered = await showNested(labels_, [{ ...nestedRows[0], labels: { c: 3, b: 2, a: 1, ...Object.fromEntries(Array.from({ length: 37 }, (_, at) => [`d${at}`, at])) } }]);
    expect(trigger().textContent).toBe("a: 1, b: 2, c: 3, +37 more");
  });

  it("draws the texts of the language it was sent", async () => {
    rendered = await showNested(labels_, [{ ...nestedRows[0], labels: { a: "x", b: "y", c: "z", d: "w" } }], { lang: "de", messages: { valueMember: wireText("{$name} = {$value}", "de"), valueSeparator: wireText(" | ", "de"), valueMore: wireText({ plural: "count", cases: { one: "{$count} weitere", other: "{$count} weitere" } }, "de") } });
    expect(trigger().textContent).toBe("a = x | b = y | c = z | 1 weitere");
  });

  it("sends nothing when Escape closes the popover, and shows the stored value again", async () => {
    rendered = await showNested(address_);
    await rendered.click(trigger());
    await rendered.enter(rendered.part("surface").querySelector("input") as HTMLInputElement, "Bergen");
    await rendered.escape();
    expect([patches(rendered), rendered.parts("surface").length, trigger().textContent]).toEqual([[], 0, "City: Oslo, Zip: 0150"]);
  });

  it("keeps the popover open with the issue drawn while the model refuses the value, and sends nothing", async () => {
    rendered = await showNested(address_);
    await rendered.click(trigger());
    await rendered.enter(rendered.part("surface").querySelector("input") as HTMLInputElement, "B");
    await rendered.click(trigger());
    expect([patches(rendered), rendered.parts("surface").length, rendered.part("field-error").textContent]).toEqual([[], 1, "Must be at least 2 characters"]);
  });

  it("sends a repeater's rows whole, in their new order, when its popover closes", async () => {
    const stepShape = { type: "object", properties: { name: { type: "string", title: "Name" } } };
    const steps_ = {
      type: "repeater",
      property: "steps",
      label: wireText("Steps"),
      description: null,
      labels: [],
      keyed: false,
      model: stepShape,
      fields: [field("name", "Name")],
      groups: [],
      present: { type: "array", items: null },
    };
    const withSteps = { ...nestedUpdate, properties: { ...nestedUpdate.properties, steps: { type: "array", title: "Steps", items: stepShape } } };
    rendered = await show([table([{ ...column("text", "Task", steps_), value: row("steps") }], { schema: withSteps, update: withSteps })], { collections: { "/api/todos": [{ ...nestedRows[0], steps: [{ name: "a", note: 1 }, { name: "b" }] }] } });
    await rendered.click(trigger());
    await rendered.click(rendered.parts("entry-move-down")[0]);
    await rendered.click(trigger());
    expect(edited(rendered)).toEqual([["application/merge-patch+json", { steps: [{ name: "b" }, { name: "a", note: 1 }] }]]);
  });

  it("sends a removed key-value entry as null", async () => {
    rendered = await showNested(labels_);
    await rendered.click(trigger());
    await rendered.click(rendered.parts("entry-remove")[1]);
    await rendered.click(trigger());
    expect(edited(rendered)).toEqual([["application/merge-patch+json", { labels: { b: null } }]]);
  });
});
