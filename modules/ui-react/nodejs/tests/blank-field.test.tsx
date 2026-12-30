// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { boundTo } from "./delegated-support.js";
import { defaultFailure, formNode, mutationSpec, recordQuery } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

const pointer = { type: "input", property: "pointer", label: "Pointer", control: "auto", allowBlank: true };
const schema = { type: "object", required: ["pointer"], properties: { pointer: { type: "string" }, name: { type: "string" } } };

const form = (model: Record<string, unknown>, fields: unknown[], overrides: Record<string, unknown> = {}) =>
  formNode("/unused", {
    id: "Test/selection",
    schema: model,
    record: null,
    fields,
    state: { address: false, store: { type: "memory" }, fields: [] },
    afterSubmit: "keep",
    onSubmit: {
      mutation: mutationSpec("/api/selections", model),
      inputs: Object.fromEntries(Object.keys(model.properties as object).map((property) => [property, boundTo("values", property)])),
      label: "Save",
      failure: defaultFailure,
    },
    ...overrides,
  });

const show = (node: ReturnType<typeof form>) => render({ path: "/", answers: { "/api/selections": () => json({}) }, pages: { "/": { title: "Selections", children: [node] } } as never });

/** An edit of a stored selection, sending a merge patch. */
const showStored = (stored: unknown, model: Record<string, unknown> = schema) => {
  const editing = form(model, [pointer], { onSubmit: null, record: { basePath: "/api/selections", key: boundTo("params", "id"), answer: model }, initialValues: boundTo("data") });
  return render({
    path: "/selections/7",
    answers: { "/api/selections/7": () => json(stored) },
    pages: { "/selections/{id}": { title: "Selection", children: [recordQuery([editing], "/api/selections", model)] } } as never,
  });
};

const sent = (r: Rendered) => r.sent.map((each) => each.body);

describe("a field with allowBlank", () => {
  it("sends the empty text of an untouched required field on a create", async () => {
    rendered = await show(form(schema, [pointer]));
    await rendered.click(rendered.part("submit"));
    expect([sent(rendered), rendered.parts("field-error")]).toEqual([[{ pointer: "" }], []]);
  });

  it("sends the empty text, never null, once an edit empties it", async () => {
    rendered = await showStored({ pointer: "/a" });
    await rendered.enter(rendered.part("input"), "");
    await rendered.click(rendered.part("submit"));
    expect(sent(rendered)).toEqual([{ pointer: "" }]);
  });

  it.each([
    ["a stored empty text", { pointer: "" }, schema],
    ["a record lacking an optional property", { name: "a" }, { ...schema, required: [] }],
  ])("is no change over %s left alone", async (_case, stored, model) => {
    rendered = await showStored(stored, model);
    await rendered.click(rendered.part("submit"));
    expect([sent(rendered), rendered.parts("field-error")]).toEqual([[{}], []]);
  });

  it("is sent empty from a repeater's row inside a union's variant", async () => {
    const step = { type: "object", required: ["pointer"], properties: { pointer: { type: "string" } } };
    const list = { type: "object", required: ["type", "steps"], properties: { type: { const: "list" }, steps: { type: "array", items: step } } };
    const steps = { type: "repeater", property: "steps", label: "Steps", description: null, labels: [], keyed: false, model: step, fields: [pointer], groups: [] };
    const union = {
      type: "union",
      property: "source",
      label: "Source",
      description: null,
      labels: [],
      discriminator: "type",
      variants: [{ value: "list", label: "List", model: list, fields: [steps], groups: [] }],
    };
    rendered = await show(form({ type: "object", properties: { source: { anyOf: [list] } } }, [union]));
    await rendered.choose(rendered.part("select"), "List");
    await rendered.click(rendered.part("entry-add"));
    await rendered.click(rendered.part("submit"));
    expect(sent(rendered)).toEqual([{ source: { type: "list", steps: [{ pointer: "" }] } }]);
  });
});
