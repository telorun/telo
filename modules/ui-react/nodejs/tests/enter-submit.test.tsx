// @vitest-environment jsdom
import { act, createElement, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, type Rendered } from "./harness.js";
import { buttonOf, call, dialogSurface, formNode, decisionSchema, defaultFailure, mutationSpec, promptOf } from "./spec-nodes.js";
import { boundTo, expressionOf, rule } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const line = { type: "object", required: ["item"], properties: { item: { type: "string" } } };
const address = { type: "object", properties: { city: { type: "string" } } };
const schema = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 2 },
    count: { type: "integer" },
    day: { type: "string", format: "date" },
    secret: { type: "string", format: "password" },
    address,
    lines: { type: "array", items: line },
  },
};

const input = (property: string) => ({ type: "input", property, label: property, control: "auto" });
const nested = { type: "object", property: "address", label: "address", model: address, fields: [input("city")], groups: [] };
const rows = {
  type: "repeater",
  property: "lines",
  label: "lines",
  description: null,
  labels: [],
  keyed: false,
  present: { type: "array", items: null },
  model: line,
  fields: [input("item")],
  groups: [],
};
const fields = [input("name"), input("count"), input("day"), input("secret"), nested, rows];

const write = (properties: string[], more: Record<string, unknown> = {}) => ({
  mutation: mutationSpec("/api/entries", schema),
  inputs: Object.fromEntries(properties.map((property) => [property, boundTo("values", property)])),
  label: "Send",
  failure: defaultFailure,
  ...more,
});

/** A form over `fields`, submitting them to `/api/entries`. */
const form = (shown: { property: string }[] = fields, overrides: Record<string, unknown> = {}, more: Record<string, unknown> = {}) =>
  formNode("/unused", {
    id: "Test/entry",
    schema,
    record: null,
    fields: shown,
    state: { address: false, store: { type: "memory" }, fields: [] },
    unsaved: "discard",
    afterSubmit: "keep",
    onSubmit: write(
      shown.map((field) => field.property),
      more,
    ),
    ...overrides,
  });

const show = (node: unknown, options: Partial<Parameters<typeof render>[0]> = {}) =>
  render({ path: "/", answers: { "/api/entries": () => json({}) }, pages: { "/": { title: "Entries", children: [node] } } as never, ...options });

const boxes = (r: Rendered) => r.parts("input") as HTMLInputElement[];
const posted = (r: Rendered) => r.sent.map((each) => each.body);

/** A press of Enter, with what the browser says of it. */
async function press(r: Rendered, element: Element, init: KeyboardEventInit = {}) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }));
  });
  await r.settle();
}

describe("Enter in a box of a form", () => {
  it.each([
    ["a text box", 0, "Ada", { name: "Ada" }],
    ["a number box", 1, "3", { count: 3 }],
    ["a date box", 2, "2026-09-01", { day: "2026-09-01" }],
    ["a password box", 3, "correct horse", { secret: "correct horse" }],
    ["a box of an object field", 4, "Bergen", { address: { city: "Bergen" } }],
  ])("submits once with what was just typed, from %s", async (_name, at, typed, sent) => {
    rendered = await show(form());
    await rendered.enter(boxes(rendered)[at], typed);
    await rendered.commit(boxes(rendered)[at], "enter");
    // An object field with nothing in it is sent empty, whichever box was typed into.
    expect(posted(rendered)).toEqual([{ address: {}, ...sent }]);
  });

  it("submits from a box of a repeater's row", async () => {
    rendered = await show(form());
    await rendered.click(rendered.part("entry-add"));
    const box = boxes(rendered).at(-1)!;
    await rendered.enter(box, "pen");
    await rendered.commit(box, "enter");
    expect(posted(rendered)).toEqual([{ address: {}, lines: [{ item: "pen" }] }]);
  });

  it("writes the record of a form over a collection", async () => {
    rendered = await show(formNode("/api/entries", { schema, fields: [input("name")], unsaved: "discard", afterSubmit: "keep" }));
    await rendered.enter(boxes(rendered)[0], "Ada");
    await rendered.commit(boxes(rendered)[0], "enter");
    expect(posted(rendered)).toEqual([{ name: "Ada" }]);
  });

  it("waits until a parsed text is read", async () => {
    let answer!: (response: Response) => void;
    const parsed = { type: "parsedText", property: "name", label: "name", parse: { path: { value: "/api/parse" }, pathParams: {}, queryParams: {} }, format: { path: { value: "/api/format" }, pathParams: {}, queryParams: {} } };
    rendered = await show(form([parsed]), { answers: { "/api/entries": () => json({}), "/api/parse": () => new Promise<Response>((resolve) => (answer = resolve)) } });
    await rendered.enter(boxes(rendered)[0], "ada l.");
    await rendered.commit(boxes(rendered)[0], "enter");
    expect(posted(rendered)).toEqual([{ text: "ada l." }]);
    await act(async () => answer(json({ value: "Ada Lovelace" })));
    await vi.waitFor(() => expect(posted(rendered!)).toEqual([{ text: "ada l." }, { name: "Ada Lovelace" }]));
  });

  it("sends nothing of a record the model refuses, and marks the field", async () => {
    rendered = await show(form([input("name")]));
    await rendered.enter(boxes(rendered)[0], "A");
    await rendered.commit(boxes(rendered)[0], "enter");
    expect([posted(rendered), rendered.parts("field-error")]).toEqual([[], [expect.anything()]]);
  });

  it("sends nothing while the write's `enabled` fails", async () => {
    rendered = await show(form([input("name")], {}, { enabled: [rule(expressionOf("has(values.count)"), "Count first")] }));
    await rendered.enter(boxes(rendered)[0], "Ada");
    await rendered.commit(boxes(rendered)[0], "enter");
    expect(posted(rendered)).toEqual([]);
  });

  it("takes no second submission while one is pending", async () => {
    rendered = await show(form([input("name")]), { answers: { "/api/entries": () => new Promise<Response>(() => {}) } });
    await rendered.enter(boxes(rendered)[0], "Ada");
    await rendered.commit(boxes(rendered)[0], "enter");
    await rendered.commit(boxes(rendered)[0], "enter");
    expect(posted(rendered)).toEqual([{ name: "Ada" }]);
  });

  it.each([
    ["composing", { isComposing: true }],
    ["ending a composition", { keyCode: 229 }],
    ["held down", { repeat: true }],
  ])("submits nothing of a press %s", async (_name, init) => {
    rendered = await show(form([input("name")]));
    await rendered.enter(boxes(rendered)[0], "Ada");
    await press(rendered, boxes(rendered)[0], init);
    expect(posted(rendered)).toEqual([]);
  });

  it("asks the write's confirmation first", async () => {
    rendered = await show(form([input("name")], {}, { confirm: "Send it?" }));
    await rendered.enter(boxes(rendered)[0], "Ada");
    await rendered.commit(boxes(rendered)[0], "enter");
    expect([rendered.part("surface-title").textContent, posted(rendered)]).toEqual(["Send it?", []]);
  });

  it("is not what Enter in a tags box, a text area, a list or a picker's search means", async () => {
    const own = {
      type: "object",
      properties: { tags: { type: "array", items: { type: "string" } }, notes: { type: "string", contentMediaType: "text/plain" }, size: { type: "string", enum: ["s", "m"] }, owner: { type: "string" } },
    };
    const picker = {
      type: "picker",
      property: "owner",
      label: "owner",
      options: {
        type: "collection",
        schema: { type: "object", properties: { id: { type: "string" } } },
        value: { root: "row", path: ["id"] },
        label: boundTo("row", "id"),
        basePath: "/api/people",
        filters: {},
        pageSize: 5,
        search: { type: "text" },
      },
      surface: dialogSurface,
    };
    rendered = await show(form([input("tags"), input("notes"), input("size"), picker], { schema: own }), { collections: { "/api/people": [{ id: "ada" }] } });
    const [tags] = boxes(rendered);
    await rendered.enter(tags, "red");
    await press(rendered, tags);
    expect(rendered.parts("tag")).toHaveLength(1);
    await press(rendered, rendered.part("textarea"));
    await rendered.open(rendered.part("select"));
    const item = rendered.parts("select-item").find((each) => each.textContent === "m")!;
    await rendered.focus(item);
    await press(rendered, item);
    await rendered.click(rendered.part("picker-trigger"));
    await rendered.enter(rendered.part("picker-search"), "a");
    await press(rendered, rendered.part("picker-search"));
    expect(rendered.requests).toContain("GET /api/people?limit=5&search=a");
    expect(posted(rendered)).toEqual([]);
  });

  it("only saves a form that saves by itself, its submit action left to the button", async () => {
    const autosave = { mutation: mutationSpec("/api/drafts", schema, { method: "PUT" }), inputs: { name: boundTo("values", "name") }, debounce: 60_000, failure: defaultFailure };
    rendered = await show(form([input("name")], { autosave }), { answers: { "/api/entries": () => json({}), "/api/drafts": () => json({}) } });
    await rendered.enter(boxes(rendered)[0], "Ada");
    await rendered.commit(boxes(rendered)[0], "enter");
    expect(rendered.requests.filter((each) => !each.startsWith("GET"))).toEqual(["PUT /api/drafts"]);
  });

  it("only commits in a form with no write", async () => {
    rendered = await show(form([input("name")], { onSubmit: null }));
    await rendered.enter(boxes(rendered)[0], "Ada");
    await rendered.commit(boxes(rendered)[0], "enter");
    expect(rendered.sent).toEqual([]);
  });

  it("submits where a theme's box reports its change and its commit in one press and keeps the key to itself", async () => {
    const TextInput = ({ value, onChange, onCommit }: { value: string; onChange(next: string): void; onCommit?(): void }) =>
      createElement("input", {
        "data-telo-part": "input",
        value,
        onChange: () => {},
        onKeyDown: (event: ReactKeyboardEvent) => {
          event.stopPropagation();
          onChange(`${value}Ada`);
          onCommit?.();
        },
      });
    rendered = await show(form([input("name")]), { controls: { stylesheets: {}, sets: [{ module: "/set.js", exports: ["TextInput"] }] }, loadModule: async () => ({ TextInput }) });
    await press(rendered, boxes(rendered)[0]);
    expect(posted(rendered)).toEqual([{ name: "Ada" }]);
  });

  it("does not submit where a control reports no commit of its own, though the focus leaves its field", async () => {
    const TextInput = () => createElement("input", { "data-telo-part": "input", onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => event.currentTarget.blur() });
    rendered = await show(form([input("name")]), { controls: { stylesheets: {}, sets: [{ module: "/set.js", exports: ["TextInput"] }] }, loadModule: async () => ({ TextInput }) });
    await rendered.focus(boxes(rendered)[0]);
    await press(rendered, boxes(rendered)[0]);
    expect([document.activeElement, posted(rendered)]).toEqual([document.body, []]);
  });
});

describe("Enter in a box of a prompt", () => {
  it("does what the dialog's button does, whichever of its fields holds it", async () => {
    const prompted = buttonOf(
      call("/api/decisions", "Approve", decisionSchema, { inputs: { author: boundTo("prompt", "author"), note: boundTo("prompt", "note"), id: { value: "p7" }, decision: { value: "approve" }, revision: { value: 3 } }, prompt: promptOf({ ...decisionSchema, properties: { ...decisionSchema.properties, note: { type: "string", title: "Note" } } }, ["author", "note"]) }),
    );
    rendered = await show(prompted, { answers: { "/api/decisions": () => json({}, 201) } });
    await rendered.click(rendered.part("button"));
    const [author, note] = boxes(rendered);
    await rendered.enter(author, "Ada");
    await rendered.enter(note, "Ship it.");
    await rendered.commit(note, "enter");
    expect(posted(rendered)).toEqual([{ id: "p7", decision: "approve", revision: 3, author: "Ada", note: "Ship it." }]);
  });
});
