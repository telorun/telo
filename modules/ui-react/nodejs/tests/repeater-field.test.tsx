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

const check = { type: "object", required: ["name"], properties: { name: { type: "string", title: "Name" } } };
const step = { type: "object", required: ["name"], properties: { name: { type: "string", title: "Name" }, checks: { type: "array", items: check } } };
const stage = { type: "object", required: ["name"], properties: { name: { type: "string", title: "Name" } } };
const pipelineSchema = {
  type: "object",
  properties: {
    steps: { type: "array", title: "Steps", items: step },
    stages: { type: "object", title: "Stages", additionalProperties: stage, propertyNames: { pattern: "^[a-z]+$" } },
  },
};

const input = (property: string, label: string) => ({ type: "input", property, label, control: "auto" });
const repeater = (property: string, label: string, keyed: boolean, model: Record<string, unknown>, fields: unknown[]) => ({
  type: "repeater",
  property,
  label,
  description: null,
  labels: [],
  keyed,
  present: { type: "array", items: null },
  model,
  fields,
  groups: [],
});
const checks = repeater("checks", "Checks", false, check, [input("name", "Name")]);

const pipelineForm = (fields: unknown[], properties: string[], start?: Record<string, unknown>) =>
  formNode("/unused", {
    id: "Test/pipeline",
    schema: pipelineSchema,
    record: null,
    ...(start ? { initialValues: { value: start } } : {}),
    fields,
    state: { address: false, store: { type: "memory" }, fields: properties },
    afterSubmit: "keep",
    onSubmit: {
      mutation: mutationSpec("/api/pipelines", pipelineSchema),
      inputs: Object.fromEntries(properties.map((property) => [property, boundTo("values", property)])),
      label: "Save",
      failure: defaultFailure,
    },
  });
const stepsForm = (start?: Record<string, unknown>) => pipelineForm([repeater("steps", "Steps", false, step, [input("name", "Name"), checks])], ["steps"], start);
const stagesForm = (start?: Record<string, unknown>) => pipelineForm([repeater("stages", "Stages", true, stage, [input("name", "Name")])], ["stages"], start);

const show = (node: unknown, answers: Record<string, () => Response> = {}) =>
  render({ path: "/", answers: { "/api/pipelines": () => json({}), ...answers }, pages: { "/": { title: "Pipelines", children: [node] } } as never });
const saves = (r: Rendered) => r.sent.filter((each) => each.request === "POST /api/pipelines").map((each) => each.body);
const values = (r: Rendered) => r.parts("input").map((each) => (each as HTMLInputElement).value);
const errors = (r: Rendered) => r.parts("field-error").map((each) => each.textContent);

describe("a repeater field over a list", () => {
  it("adds, moves and removes rows, and sends each whole, the members it does not enter as they were read", async () => {
    rendered = await show(stepsForm({ steps: [{ name: "fetch", timeout: 5 }, { name: "store", checks: [{ name: "size", level: "warn" }] }] }));
    expect(values(rendered)).toEqual(["fetch", "store", "size"]);
    await rendered.click(rendered.parts("entry-move-up")[1]);
    await rendered.click(rendered.parts("entry-add").at(-1)!);
    await rendered.enter(rendered.parts("input")[3], "report");
    await rendered.click(rendered.parts("entry-remove")[2]);
    await rendered.click(rendered.part("submit"));
    expect(saves(rendered)).toEqual([{ steps: [{ name: "store", checks: [{ name: "size", level: "warn" }] }, { name: "report" }] }]);
  });

  it("puts a refusal naming a row's member, however deep, on that nested field", async () => {
    const issue = { pointer: "/body/steps/1/checks/0/name", keyword: "minLength", params: { limit: 1 } };
    const refusal = { type: "about:blank", title: "Bad Request", status: 400, code: "ERR_INPUT_INVALID", data: { issues: [issue] } };
    rendered = await show(stepsForm({ steps: [{ name: "fetch" }, { name: "store", checks: [{ name: "size" }] }] }), { "/api/pipelines": () => json(refusal, 400) });
    await rendered.click(rendered.part("submit"));
    const rows = rendered.parts("entry");
    expect(rows.map((row) => row.querySelectorAll('[data-telo-part="field-error"]').length)).toEqual([0, 1, 1]);
  });

  it("draws each row as a group named by its position", async () => {
    rendered = await show(stepsForm({ steps: [{ name: "fetch" }, { name: "store", checks: [{ name: "size" }] }] }));
    expect(rendered.parts("entry").map((row) => [row.getAttribute("role"), row.getAttribute("aria-label")])).toEqual([
      ["group", "Entry 1"],
      ["group", "Entry 2"],
      ["group", "Entry 1"],
    ]);
  });
});

describe("a repeater field over a map", () => {
  it("enters each row's key, and sends the rows under their keys", async () => {
    rendered = await show(stagesForm());
    await rendered.click(rendered.part("entry-add"));
    const [key, name] = rendered.parts("input");
    await rendered.enter(key, "build");
    await rendered.enter(name, "compile");
    await rendered.click(rendered.part("submit"));
    expect(saves(rendered)).toEqual([{ stages: { build: { name: "compile" } } }]);
  });

  it("refuses a repeated key and a key against the key pattern, and sends nothing", async () => {
    rendered = await show(stagesForm({ stages: { build: { name: "a" } } }));
    await rendered.click(rendered.part("entry-add"));
    await rendered.enter(rendered.parts("input")[2], "build");
    await rendered.enter(rendered.parts("input")[3], "b");
    await rendered.click(rendered.part("submit"));
    const repeated = errors(rendered);
    await rendered.enter(rendered.parts("input")[2], "Not Allowed");
    await rendered.click(rendered.part("submit"));
    expect([repeated, errors(rendered), saves(rendered)]).toEqual([["Another entry has this key"], ["Has a name that is not allowed: Not Allowed"], []]);
  });

  it("names a row by its key once entered, and describes the key box by the row's error", async () => {
    const issue = { pointer: "/body/stages/build", keyword: "additionalProperties", params: { additionalProperty: "extra" } };
    const refusal = { type: "about:blank", title: "Bad Request", status: 400, code: "ERR_INPUT_INVALID", data: { issues: [issue] } };
    rendered = await show(stagesForm({ stages: { build: { name: "a" } } }), { "/api/pipelines": () => json(refusal, 400) });
    await rendered.click(rendered.part("entry-add"));
    const unnamed = rendered.parts("entry").map((row) => row.getAttribute("aria-label"));
    await rendered.click(rendered.parts("entry-remove")[1]);
    await rendered.click(rendered.part("submit"));
    const [row] = rendered.parts("entry");
    const error = row!.querySelector(':scope > [data-telo-part="field-error"]')!;
    expect([unnamed, row!.getAttribute("aria-label"), row!.querySelector("input")!.getAttribute("aria-describedby") === error.id, error.id !== ""]).toEqual([
      ["Entry build", "Entry 2"],
      "Entry build",
      true,
      true,
    ]);
  });
});
