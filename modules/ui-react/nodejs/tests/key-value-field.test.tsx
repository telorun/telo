// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyEntry, enteredRecord, enteredValues, fieldFindings, HeldValue, type EntryRow, type Field } from "../src/browser/record-fields.js";
import { boundTo } from "./delegated-support.js";
import { render, type Rendered } from "./harness.js";
import { defaultFailure, formNode, mutationSpec } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const labels = { type: "object", title: "Labels", additionalProperties: { type: "string" }, propertyNames: { pattern: "^[a-z]+$" } };
const annotations = { type: "object", title: "Annotations", additionalProperties: { anyOf: [{ type: "string" }, { type: "object" }] } };
const summary = { title: "Summary", anyOf: [{ type: "string" }, { type: "object", additionalProperties: { type: "string" } }] };
const ruleSchema = { type: "object", properties: { name: { type: "string", title: "Name" }, labels, annotations, summary } };

const input = (property: string, label: string) => ({ type: "input", property, label, control: "auto" });
const keyValue = (property: string, label: string) => ({ type: "keyValue", property, label, description: null, control: "auto" });

/** A free-standing form over the rule schema, saved to `/api/rules`, starting from `start` where given. */
const ruleForm = (fields: unknown[], properties: string[], start?: Record<string, unknown>) =>
  formNode("/unused", {
    id: "Test/rule",
    schema: ruleSchema,
    record: null,
    ...(start ? { initialValues: { value: start } } : {}),
    fields,
    state: { address: false, store: { type: "memory" }, fields: properties },
    afterSubmit: "keep",
    onSubmit: {
      mutation: mutationSpec("/api/rules", ruleSchema),
      inputs: Object.fromEntries(properties.map((property) => [property, boundTo("values", property)])),
      label: "Save",
      failure: defaultFailure,
    },
  });

const show = (node: unknown) =>
  render({ path: "/", answers: { "/api/rules": () => json({}) }, pages: { "/": { title: "Rules", children: [node] } } as never });

const saves = (r: Rendered) => r.sent.filter((each) => each.request === "POST /api/rules").map((each) => each.body);
const inputs = (r: Rendered) => r.parts("input").map((each) => (each as HTMLInputElement).value);
const errors = (r: Rendered) => r.parts("field-error").map((each) => each.textContent);
const labelsForm = () => ruleForm([keyValue("labels", "Labels")], ["labels"]);

/** Add a row and type its key and value. */
async function addRow(r: Rendered, key: string, value: string) {
  await r.click(r.part("entry-add"));
  const boxes = r.parts("input");
  await r.enter(boxes[boxes.length - 2], key);
  await r.enter(boxes[boxes.length - 1], value);
}

describe("a key-value field", () => {
  it("adds rows and sends them as the property's map, in the order they were added", async () => {
    rendered = await show(labelsForm());
    await addRow(rendered, "team", "ops");
    await addRow(rendered, "env", "prod");
    await rendered.click(rendered.part("submit"));
    const [body] = saves(rendered);
    expect([JSON.stringify(body), rendered.parts("entry").length]).toEqual([JSON.stringify({ labels: { team: "ops", env: "prod" } }), 2]);
  });

  it("edits a row's key and value, and removes a row", async () => {
    rendered = await show(ruleForm([keyValue("labels", "Labels")], ["labels"], { labels: { team: "ops", env: "prod" } }));
    expect(inputs(rendered)).toEqual(["team", "ops", "env", "prod"]);
    const boxes = rendered.parts("input");
    await rendered.enter(boxes[1], "sre");
    await rendered.enter(boxes[2], "stage");
    await rendered.click(rendered.parts("entry-remove")[1]);
    expect(inputs(rendered)).toEqual(["team", "sre"]);
  });

  it("leaves an emptied map out of the record sent", async () => {
    rendered = await show(ruleForm([input("name", "Name"), keyValue("labels", "Labels")], ["name", "labels"], { name: "slow", labels: { team: "ops" } }));
    await rendered.click(rendered.part("entry-remove"));
    await rendered.click(rendered.part("submit"));
    expect(saves(rendered)).toEqual([{ name: "slow" }]);
  });

  it("refuses an empty key and a repeated one with its keyed text, and sends nothing", async () => {
    rendered = await show(labelsForm());
    await rendered.click(rendered.part("entry-add"));
    await rendered.click(rendered.part("submit"));
    const empty = errors(rendered);
    await rendered.enter(rendered.parts("input")[0], "team");
    await addRow(rendered, "team", "dup");
    await rendered.click(rendered.part("submit"));
    expect([empty, errors(rendered), saves(rendered)]).toEqual([["A key is required"], ["Another entry has this key"], []]);
  });

  it("checks each key against the model's propertyNames", async () => {
    rendered = await show(labelsForm());
    await addRow(rendered, "Not Allowed", "x");
    await rendered.click(rendered.part("submit"));
    expect([errors(rendered), saves(rendered)]).toEqual([["Has a name that is not allowed: Not Allowed"], []]);
  });

  it("is entered inside an object field, which sends the map under its property", async () => {
    const nested = { type: "object", properties: { inner: { type: "object" } } };
    const node = formNode("/unused", {
      id: "Test/nested",
      schema: nested,
      record: null,
      fields: [{ type: "object", property: "inner", label: "Inner", description: null, labels: [], model: ruleSchema, fields: [keyValue("labels", "Labels")], groups: [] }],
      state: { address: false, store: { type: "memory" }, fields: ["inner"] },
      afterSubmit: "keep",
      onSubmit: { mutation: mutationSpec("/api/rules", nested), inputs: { inner: boundTo("values", "inner") }, label: "Save", failure: defaultFailure },
    });
    rendered = await show(node);
    await addRow(rendered, "team", "ops");
    await rendered.click(rendered.part("submit"));
    expect(saves(rendered)).toEqual([{ inner: { labels: { team: "ops" } } }]);
  });
});

describe("a value of another branch of a union", () => {
  const stored = { summary: { k: "v", n: "1" }, annotations: { runbook: "wiki", links: { a: "b" } } };

  it("is drawn read-only, and sent byte-equal when the record is saved", async () => {
    rendered = await show(ruleForm([input("summary", "Summary"), keyValue("annotations", "Annotations")], ["summary", "annotations"], stored));
    expect([rendered.parts("held-value").map((each) => each.textContent), rendered.parts("input").length]).toEqual([
      ['{"k":"v","n":"1"}Remove entry', '{"a":"b"}Remove entry'],
      3,
    ]);
    await rendered.click(rendered.part("submit"));
    expect(JSON.stringify(saves(rendered)[0])).toEqual(JSON.stringify(stored));
  });

  it("is replaced by a value of the entered branch once removed", async () => {
    rendered = await show(ruleForm([input("summary", "Summary")], ["summary"], stored));
    await rendered.click(rendered.part("entry-remove"));
    await rendered.enter(rendered.part("input"), "words");
    await rendered.click(rendered.part("submit"));
    expect(saves(rendered)).toEqual([{ summary: "words" }]);
  });
});

const held = JSON.parse(readFileSync(join(process.cwd(), "../../ui/conformance/held-values.json"), "utf8")).rows as {
  name: string;
  schema: Record<string, any>;
  fields: { type: Field["type"]; property: string }[];
  stored: Record<string, unknown>;
  steps: ({ remove: string; row?: number } | { enter: string; row?: number; value: string })[];
  shows: Record<string, "held" | "entered">;
  sent: Record<string, unknown>;
  problems: string[];
}[];

describe("the held-values rows", () => {
  it.each(held)("$name", (row) => {
    const fields: Field[] = row.fields.map((field) => ({ ...field, label: { message: [field.property], lang: "und" } }) as Field);
    const values = enteredValues(row.schema, fields, row.stored);
    const member = (property: string): Field => ({ type: "input", property, label: { message: [property], lang: "und" }, control: "auto" });
    for (const step of row.steps) {
      const property = "remove" in step ? step.remove : step.enter;
      const schema = row.schema.properties[property];
      const place = step.row === undefined ? undefined : (values[property] as EntryRow[])[step.row];
      // A union's removed variant leaves its chooser, which is the field's own to make.
      const union = fields.find((field) => field.property === property && field.type === "union");
      const next = "remove" in step ? emptyEntry(union ?? member(property), place ? schema.additionalProperties : schema) : step.value;
      if (place) place.value = next;
      else values[property] = next;
    }
    const shown = Object.fromEntries(
      Object.keys(row.shows).map((place) => {
        const [property, at] = place.split("/");
        const value = at === undefined ? values[property] : (values[property] as EntryRow[])[Number(at)].value;
        return [place, value instanceof HeldValue ? "held" : "entered"];
      }),
    );
    const record = enteredRecord(row.schema, fields, values);
    const say = (key: string) => key;
    expect({ shown, sent: JSON.stringify(record), problems: Object.keys(fieldFindings(row.schema, fields, record, values, say as never)) }).toEqual({
      shown: row.shows,
      sent: JSON.stringify(row.sent),
      problems: row.problems,
    });
  });
});
