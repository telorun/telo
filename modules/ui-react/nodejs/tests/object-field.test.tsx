// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, type Rendered } from "./harness.js";
import { defaultFailure, formNode, mutationSpec } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const extra = { type: "object", properties: { depth: { type: "integer", title: "Depth" } } };
const argumentsModel = {
  type: "object",
  required: ["window"],
  properties: { window: { type: "string", title: "Window", minLength: 1 }, extra },
};
const ruleSchema = { type: "object", required: ["name", "inputs"], properties: { name: { type: "string", title: "Name" }, inputs: { type: "object" } } };

const input = (property: string, label: string) => ({ type: "input", property, label, control: "auto" });
const objectField = (property: string, label: string, model: Record<string, unknown>, fields: unknown[], more: Record<string, unknown> = {}) => ({
  type: "object",
  property,
  label,
  description: null,
  labels: [],
  model,
  fields,
  groups: [],
  ...more,
});

/** A rule form whose `inputs` are a nested record over the arguments model, one level further down in `extra`, saved to `/api/rules`. */
const ruleForm = (overrides: Record<string, unknown> = {}) =>
  formNode("/unused", {
    id: "Test/rule",
    schema: ruleSchema,
    record: null,
    fields: [input("name", "Name"), objectField("inputs", "Inputs", argumentsModel, [input("window", "Window"), objectField("extra", "Extra", extra, [input("depth", "Depth")])])],
    state: { address: false, store: { type: "memory" }, fields: ["name", "inputs"] },
    afterSubmit: "keep",
    onSubmit: {
      mutation: mutationSpec("/api/rules", ruleSchema),
      inputs: { name: boundTo("values", "name"), inputs: boundTo("values", "inputs") },
      label: "Save",
      failure: defaultFailure,
    },
    ...overrides,
  });

const show = (node = ruleForm(), answers: Record<string, () => Response> = {}) =>
  render({ path: "/", answers: { "/api/rules": () => json({}), ...answers }, pages: { "/": { title: "Rules", children: [node] } } as never });

const saves = (r: Rendered) => r.sent.filter((each) => each.request === "POST /api/rules").map((each) => each.body);
const legends = (r: Rendered) => r.parts("field-group-label").map((each) => each.textContent);
const errorsOf = (r: Rendered) => r.parts("field").map((each) => each.querySelector(':scope > [data-telo-part="field-error"]')?.textContent);

describe("an object field", () => {
  it("draws its nested fields in a fieldset, one level at a time", async () => {
    rendered = await show();
    expect([legends(rendered), rendered.parts("input").length]).toEqual([["Inputs", "Extra"], 3]);
  });

  it("sends the nested record whole under its property", async () => {
    rendered = await show();
    const [name, window, depth] = rendered.parts("input");
    await rendered.enter(name, "slow");
    await rendered.enter(window, "5m");
    await rendered.enter(depth, "3");
    await rendered.click(rendered.part("submit"));
    expect(saves(rendered)).toEqual([{ name: "slow", inputs: { window: "5m", extra: { depth: 3 } } }]);
  });

  it("holds the nested record to its own model beside its property's, naming the nested field", async () => {
    rendered = await show();
    await rendered.enter(rendered.parts("input")[0], "slow");
    await rendered.click(rendered.part("submit"));
    expect([saves(rendered), errorsOf(rendered)]).toEqual([[], [undefined, undefined, "Is required", undefined, undefined]]);
  });

  it("is unsaved while a nested value differs from the saved one, and starts again from the values it started with", async () => {
    rendered = await show(ruleForm({ afterSubmit: "again" }));
    const [name, window] = rendered.parts("input");
    await rendered.enter(name, "slow");
    await rendered.enter(window, "5m");
    expect(rendered.part("form").getAttribute("data-dirty")).toBe("true");
    await rendered.click(rendered.part("submit"));
    expect([rendered.parts("input").map((each) => (each as HTMLInputElement).value), rendered.part("form").getAttribute("data-dirty")]).toEqual([["", "", ""], null]);
  });

  it("puts a refusal naming a nested member on the nested field", async () => {
    const issue = { pointer: "/body/inputs/extra/depth", keyword: "type", params: { type: "integer" } };
    const refusal = { type: "about:blank", title: "Bad Request", status: 400, code: "ERR_INPUT_INVALID", data: { issues: [issue] } };
    rendered = await show(ruleForm(), { "/api/rules": () => json(refusal, 400) });
    const [name, window] = rendered.parts("input");
    await rendered.enter(name, "slow");
    await rendered.enter(window, "5m");
    await rendered.click(rendered.part("submit"));
    expect(errorsOf(rendered)).toEqual([undefined, undefined, undefined, undefined, "Must be integer"]);
  });
});
