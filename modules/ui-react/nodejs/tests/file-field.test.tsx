// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, type Rendered } from "./harness.js";
import { boundTo } from "./delegated-support.js";
import { defaultFailure, formNode, memoryState, mutationSpec } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.restoreAllMocks();
});

const STREAM = { "x-telo-type": { name: "Telo.Stream", of: "Telo.Bytes" } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const values = (...path: string[]) => boundTo("values", ...path);

const fileField = (property: string, more: Record<string, unknown> = {}) => ({
  type: "file",
  property,
  label: property,
  description: null,
  labels: [],
  display: "button",
  multiple: false,
  mediaTypes: null,
  maxBytes: null,
  ...more,
});
const input = (property: string) => ({ type: "input", property, label: property, control: "auto" });

const model = (properties: Record<string, unknown>) => ({ type: "object", properties });

/** A form entering `properties` and submitting them to `/api/import` as multipart. */
function importForm(properties: Record<string, unknown>, fields: unknown[], mutation: Record<string, unknown> = {}) {
  const schema = model(properties);
  return formNode("/unused", {
    id: "Test/import",
    schema,
    record: null,
    fields,
    state: memoryState([]),
    afterSubmit: "keep",
    onSubmit: {
      mutation: mutationSpec("/api/import", schema, { contentType: "multipart/form-data", ...mutation }),
      inputs: Object.fromEntries(Object.keys(properties).map((property) => [property, values(property)])),
      label: "Import",
      failure: defaultFailure,
    },
  });
}

const show = (node: unknown) =>
  render({ path: "/", answers: { "/api/import": () => json({}) }, pages: { "/": { title: "Import", children: [node] } } as never });

/** Files the person drops on the field's own element. */
async function dropOn(element: Element, ...files: File[]) {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files } });
  await act(async () => void element.dispatchEvent(event));
}

const csv = (name: string, type = "text/csv") => new File(["a,b"], name, { type });
const names = (r: Rendered) => r.parts("file-name").map((each) => each.textContent);
const findings = (r: Rendered) => r.parts("field-error").map((each) => each.textContent);
const body = (r: Rendered) => r.sent.find((each) => each.request === "POST /api/import")?.body;

const BIG = { property: "files", more: { display: "dropzone", multiple: true, mediaTypes: ["text/csv"], maxBytes: 1048576 } };
const list = { type: "array", minItems: 1, maxItems: 5, items: STREAM };

describe("a file field over a list", () => {
  it("admits five files, sends them as five repeated parts typed by their extension, and refuses a sixth and a png without blocking the submit", async () => {
    rendered = await show(importForm({ files: list, plan: { type: "string" } }, [fileField(BIG.property, BIG.more), input("plan")]));
    const drop = () => rendered!.part("files");
    await dropOn(drop(), csv("a.csv"), csv("b.csv", "application/vnd.ms-excel"), csv("c.csv", ""));
    await dropOn(drop(), csv("d.csv"), csv("e.csv"));
    expect(names(rendered)).toEqual(["a.csv", "b.csv", "c.csv", "d.csv", "e.csv"]);
    await dropOn(drop(), csv("f.csv"));
    expect([names(rendered).length, findings(rendered)]).toEqual([5, ["Must have at most 5 items"]]);
    await dropOn(drop(), csv("logo.png", "image/png"));
    expect([names(rendered).length, findings(rendered)]).toEqual([5, ["logo.png is not one of: text/csv."]]);
    await rendered.enter(rendered.part("input"), "pro");
    await dropOn(drop(), csv("g.csv"));
    // The refusal shown does not stop the submit.
    await rendered.click(rendered.part("submit"));
    expect(body(rendered)).toEqual([
      ...["a", "b", "c", "d", "e"].map((name) => ({ name: "files", filename: `${name}.csv`, type: "text/csv", size: 3 })),
      { name: "plan", value: "pro" },
    ]);
    expect(rendered.sent[0].contentType).toMatch(/^multipart\/form-data; boundary=\S+$/);
  });

  it("clears its refusals at the next removal", async () => {
    rendered = await show(importForm({ files: list }, [fileField(BIG.property, BIG.more)]));
    await dropOn(rendered.part("files"), csv("a.csv"), csv("logo.png", "image/png"));
    expect(findings(rendered)).toEqual(["logo.png is not one of: text/csv."]);
    await rendered.click(rendered.part("file-remove"));
    expect([names(rendered), findings(rendered)]).toEqual([[], []]);
  });
});

describe("a file field over a single file", () => {
  it("keeps the previous file through a refused one and sends it as one file part beside a text part and a JSON part", async () => {
    const properties = { file: STREAM, note: { type: "string" }, copies: { type: "integer" } };
    rendered = await show(importForm(properties, [fileField("file", { mediaTypes: ["text/csv"] }), input("note"), input("copies")]));
    await dropOn(rendered.part("files"), csv("a.csv"));
    await dropOn(rendered.part("files"), csv("logo.png", "image/png"));
    expect([names(rendered), findings(rendered)]).toEqual([["a.csv"], ["logo.png is not one of: text/csv."]]);
    const [note, copies] = rendered.parts("input");
    await rendered.enter(note, "hello");
    await rendered.enter(copies, "3");
    await rendered.click(rendered.part("submit"));
    expect(body(rendered)).toEqual([
      { name: "file", filename: "a.csv", type: "text/csv", size: 3 },
      { name: "note", value: "hello" },
      { name: "copies", type: "application/json", value: "3" },
    ]);
  });

  it("sends a file with no media type as application/octet-stream", async () => {
    rendered = await show(importForm({ file: STREAM }, [fileField("file")]));
    await dropOn(rendered.part("files"), csv("README", ""));
    await rendered.click(rendered.part("submit"));
    expect(body(rendered)).toEqual([{ name: "file", filename: "README", type: "application/octet-stream", size: 3 }]);
  });
});

describe("the window's drop", () => {
  const stray = async (target: Element) => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [csv("x.csv")] } });
    await act(async () => void target.dispatchEvent(event));
    return event;
  };

  it("leaves a drop to the browser while no file field is drawn, and takes it while one is", async () => {
    rendered = await show({ type: "text", text: "Nothing to upload", style: "title" });
    expect((await stray(document.body)).defaultPrevented).toBe(false);
    rendered.unmount();
    rendered = await show(importForm({ file: STREAM }, [fileField("file")]));
    const taken = await stray(document.body);
    expect([taken.defaultPrevented, names(rendered)]).toEqual([true, ["x.csv"]]);
    rendered.unmount();
    rendered = undefined;
    expect((await stray(document.body)).defaultPrevented).toBe(false);
  });
});
