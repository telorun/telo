// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, type Rendered } from "./harness.js";
import { address, defaultFailure, formNode, memoryState, mutationSpec } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const pickerSchema = { type: "object", required: ["group"], properties: { group: { type: "string", title: "Group", enum: ["north", "south"] } } };
const answerSchema = { type: "object", required: ["items"], properties: { items: { type: "array", items: { type: "object", properties: { name: { type: "string" } } } } } };
const saveSchema = { type: "object", properties: { note: { type: "string" }, group: { type: "string" }, items: { type: "array", items: { type: "object", properties: { name: { type: "string" } } } } } };

const picker = formNode("/unused", {
  id: "Test/picker",
  schema: pickerSchema,
  record: null,
  fields: [{ type: "input", property: "group", label: "Group", control: "options" }],
  state: memoryState(["group"]),
});

/** A form inside the query node, writing what `form` and `data` hold where it is placed. */
const writer = (write: "onSubmit" | "autosave") =>
  formNode("/unused", {
    id: `Test/${write}`,
    schema: { type: "object", properties: { note: { type: "string", title: "Note" } } },
    record: null,
    fields: [{ type: "input", property: "note", label: "Note", control: "auto" }],
    state: memoryState(["note"]),
    [write]: {
      mutation: mutationSpec("/api/save", saveSchema, write === "autosave" ? { method: "PUT" } : {}),
      inputs: { note: boundTo("values", "note"), group: boundTo("form", "group"), items: boundTo("data", "items") },
      label: "Save",
      ...(write === "autosave" ? { debounce: 0 } : {}),
      failure: defaultFailure,
    },
  });

const reading = (write: "onSubmit" | "autosave") => ({
  type: "query",
  query: {
    id: "Test/read",
    schema: answerSchema,
    method: "GET",
    url: address("/api/groups/{group}", { group: boundTo("form", "group") }),
    input: null,
    query: {},
    form: "Test/picker",
    reloadOn: [],
  },
  content: [writer(write)],
  loading: [],
  failure: [defaultFailure],
  fill: false,
});

describe("a form placed in a query node", () => {
  it("submits what form and data held for the answer drawn, until the query reads again", async () => {
    const waiting: ((response: Response) => void)[] = [];
    let hold = false;
    rendered = await render({
      path: "/",
      answers: {
        "/api/groups": () => (hold ? new Promise<Response>((resolve) => waiting.push(resolve)) : json({ items: [{ name: "Ada" }] })),
        "/api/save": () => json({}),
      },
      pages: { "/": { title: "Rules", children: [picker, reading("onSubmit")] } },
    } as never);
    const saved = () => rendered!.sent.filter((each) => each.request.startsWith("POST /api/save")).map((each) => each.body);
    const read = () => rendered!.requests.filter((request) => request.startsWith("GET /api/groups")).length;

    // The picked record moves on; the read it caused is still on its way.
    await rendered!.click(rendered!.parts("option")[0]);
    expect(read()).toBe(1);
    hold = true;
    await rendered!.click(rendered!.parts("option")[1]);
    expect(read()).toBe(2);
    await rendered!.click(rendered!.part("submit"));
    expect(saved()).toEqual([{ group: "north", items: [{ name: "Ada" }] }]);

    waiting.shift()!(json({ items: [{ name: "Grace" }] }));
    await rendered!.settle();
    await rendered!.click(rendered!.part("submit"));
    expect(saved()).toEqual([
      { group: "north", items: [{ name: "Ada" }] },
      { group: "south", items: [{ name: "Grace" }] },
    ]);
  });

  it("autosaves from the same snapshot", async () => {
    rendered = await render({
      path: "/",
      answers: { "/api/groups": () => json({ items: [{ name: "Ada" }] }), "/api/save": () => json({}) },
      pages: { "/": { title: "Rules", children: [picker, reading("autosave")] } },
    } as never);
    await rendered.click(rendered.parts("option")[0]);
    await rendered.settle();
    await rendered.enter(rendered.parts("input")[0], "n");
    await rendered.settle();
    expect(rendered.sent.filter((each) => each.request.startsWith("PUT /api/save")).map((each) => each.body)).toEqual([{ group: "north", items: [{ name: "Ada" }], note: "n" }]);
  });
});
