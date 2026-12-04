// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, type Rendered } from "./harness.js";
import { address, defaultFailure, formNode, mutationSpec } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body)) as Record<string, unknown>;

const expression = { type: "object", additionalProperties: false, required: ["metric"], properties: { metric: { type: "string" } } };
const ruleSchema = { type: "object", required: ["expr"], properties: { expr: expression } };

/** A form entering a rule's expression as text, read by `/api/expr/parse` and written by `/api/expr/format`, submitted to `/api/rules`. */
const ruleForm = (overrides: Record<string, unknown> = {}) =>
  formNode("/unused", {
    id: "Test/rule",
    schema: ruleSchema,
    record: null,
    fields: [{ type: "parsedText", property: "expr", label: "Expression", parse: address("/api/expr/parse"), format: address("/api/expr/format") }],
    state: { key: "rule", address: true, store: { type: "memory" }, fields: ["expr"] },
    afterSubmit: "keep",
    onSubmit: { mutation: mutationSpec("/api/rules", ruleSchema), inputs: { expr: boundTo("values", "expr") }, label: "Save", failure: defaultFailure },
    ...overrides,
  });

const show = (answers: Record<string, (request: { init?: RequestInit }) => Response | Promise<Response>>, node = ruleForm()) =>
  render({ path: "/", prefix: "/admin", answers: { "/admin/api/rules": () => json({}), ...answers }, pages: { "/": { title: "Rules", children: [node] } } as never });

const field = (r: Rendered) => r.part("input") as HTMLInputElement;
const error = (r: Rendered) => r.part("field").querySelector('[data-telo-part="field-error"]')?.textContent;
const saves = (r: Rendered) => r.sent.filter((each) => each.request === "POST /admin/api/rules").map((each) => each.body);

describe("a parsed-text field", () => {
  it("formats a held value once for the text it shows", async () => {
    const formats: unknown[] = [];
    rendered = await show(
      { "/admin/api/expr/format": ({ init }) => (formats.push(bodyOf(init)), json({ text: "up" })) },
      ruleForm({ initialValues: { value: { expr: { metric: "up" } } } }),
    );
    await vi.waitFor(() => expect(field(rendered!).value).toBe("up"));
    await rendered.settle();
    expect(formats).toEqual([{ value: { metric: "up" } }]);
  });

  it("holds a submission until the shown text is read, then sends and keeps only the value", async () => {
    let answer!: (response: Response) => void;
    rendered = await show({ "/admin/api/expr/parse": () => new Promise<Response>((resolve) => (answer = resolve)) });
    await rendered.enter(field(rendered), "up > 1");
    await rendered.click(rendered.part("submit"));
    await vi.waitFor(() => expect(rendered!.sent.map((each) => each.request)).toContain("POST /admin/api/expr/parse"));
    expect([rendered.sent.find((each) => each.request === "POST /admin/api/expr/parse")?.body, saves(rendered)]).toEqual([{ text: "up > 1" }, []]);
    answer(json({ value: { metric: "parsed" } }));
    await vi.waitFor(() => expect(saves(rendered!)).toEqual([{ expr: { metric: "parsed" } }]));
    expect(new URLSearchParams(window.location.search).get("_telo.v.rule.expr")).toBe('{"metric":"parsed"}');
  });

  it("blocks a submission with the refused text's issue on the field", async () => {
    const refusal = { type: "about:blank", title: "Bad Request", status: 400, code: "ERR_INPUT_INVALID", data: { issues: [{ pointer: "/body/text", keyword: "format", params: { format: "promql" } }] } };
    rendered = await show({ "/admin/api/expr/parse": () => json(refusal, 400) });
    await rendered.enter(field(rendered), "up >");
    await rendered.commit(field(rendered), "enter");
    await vi.waitFor(() => expect(error(rendered!)).toBe("Is not a valid promql"));
    await rendered.click(rendered.part("submit"));
    await rendered.settle();
    expect([saves(rendered), error(rendered), field(rendered).value]).toEqual([[], "Is not a valid promql", "up >"]);
  });
});
