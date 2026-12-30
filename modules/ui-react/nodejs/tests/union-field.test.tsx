// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { boundTo, equalsTo } from "./delegated-support.js";
import { defaultFailure, formNode, mutationSpec, recordQuery } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const emailModel = { type: "object", required: ["type", "to"], additionalProperties: false, properties: { type: { const: "email" }, to: { type: "string" } } };
const webhookModel = { type: "object", required: ["type", "url"], additionalProperties: false, properties: { type: { const: "webhook" }, url: { type: "string" } } };
const channel = { anyOf: [emailModel, webhookModel, { type: "object", required: ["type"], properties: { type: { const: "pager" } } }] };
const routeSchema = { type: "object", properties: { name: { type: "string" }, channel } };

const input = (property: string, label: string, more: Record<string, unknown> = {}) => ({ type: "input", property, label, control: "auto", ...more });
const variant = (value: string, label: string, model: Record<string, unknown>, fields: unknown[]) => ({ value, label, model, fields, groups: [] });
const union = {
  type: "union",
  property: "channel",
  label: "Send to",
  description: null,
  labels: [],
  discriminator: "type",
  // The webhook's field is shown by a condition reading the discriminator, which no field enters.
  variants: [
    variant("email", "E-mail", emailModel, [input("to", "Address")]),
    variant("webhook", "Web address", webhookModel, [input("url", "URL", { visible: equalsTo(boundTo("values", "type"), "webhook") })]),
  ],
};

const form = (schema: Record<string, unknown>, fields: unknown[], overrides: Record<string, unknown> = {}) =>
  formNode("/unused", {
    id: "Test/route",
    schema,
    record: null,
    fields,
    state: { address: false, store: { type: "memory" }, fields: [] },
    afterSubmit: "keep",
    onSubmit: {
      mutation: mutationSpec("/api/routes", schema),
      inputs: Object.fromEntries(Object.keys(schema.properties as object).map((property) => [property, boundTo("values", property)])),
      label: "Save",
      failure: defaultFailure,
    },
    ...overrides,
  });

/** The form over a stored route, sending an edit of it as a merge patch. */
const editing = (schema: Record<string, unknown> = routeSchema) =>
  form(schema, [input("name", "Name"), union], { onSubmit: null, record: { basePath: "/api/routes", key: boundTo("params", "id"), answer: schema }, initialValues: boundTo("data") });

const showStored = (stored: unknown, schema?: Record<string, unknown>) =>
  render({
    path: "/routes/7",
    answers: { "/api/routes/7": () => json(stored) },
    pages: { "/routes/{id}": { title: "Route", children: [recordQuery([editing(schema)], "/api/routes", routeSchema)] } } as never,
  });

const show = (node: ReturnType<typeof form>) => render({ path: "/", answers: { "/api/routes": () => json({}) }, pages: { "/": { title: "Routes", children: [node] } } as never });

const sent = (r: Rendered) => r.sent.map((each) => each.body);
const values = (r: Rendered) => r.parts("input").map((each) => (each as HTMLInputElement).value);

describe("a union field", () => {
  it("draws the chosen variant's fields, keeps what each held while switching and sends the chosen one", async () => {
    rendered = await show(form(routeSchema, [union]));
    const chooser = () => rendered!.part("select");
    expect([await rendered.choices(chooser()), rendered.parts("input")]).toEqual([["None", "E-mail", "Web address"], []]);
    await rendered.choose(chooser(), "E-mail");
    await rendered.enter(rendered.part("input"), "ops@acme.example");
    await rendered.choose(chooser(), "Web address");
    await rendered.enter(rendered.part("input"), "https://acme.example");
    await rendered.choose(chooser(), "E-mail");
    expect(values(rendered)).toEqual(["ops@acme.example"]);
    await rendered.click(rendered.part("submit"));
    expect(sent(rendered)).toEqual([{ channel: { type: "email", to: "ops@acme.example" } }]);
  });

  it("is saved without its property once nothing is chosen, a stored one removed", async () => {
    rendered = await showStored({ name: "On call", channel: { type: "email", to: "a@acme.example" } });
    await rendered.choose(rendered.part("select"), "None");
    await rendered.click(rendered.part("submit"));
    expect(sent(rendered)).toEqual([{ channel: null }]);
  });

  it("is refused with nothing chosen where its property is required, and restores what was typed", async () => {
    rendered = await showStored({ name: "On call", channel: { type: "email", to: "a@acme.example" } }, { ...routeSchema, required: ["channel"] });
    const chooser = () => rendered!.part("select");
    await rendered.enter(rendered.parts("input")[1]!, "b@acme.example");
    await rendered.choose(chooser(), "None");
    await rendered.click(rendered.part("submit"));
    const refused = rendered.parts("field-error").map((each) => [chooser().getAttribute("aria-describedby")?.split(" ").includes(each.id), each.textContent]);
    expect([sent(rendered), refused]).toEqual([[], [[true, "Is required"]]]);
    await rendered.choose(chooser(), "E-mail");
    expect(values(rendered)[1]).toBe("b@acme.example");
  });

  it("shows a stored variant it does not offer read-only and leaves it unchanged by a save", async () => {
    rendered = await showStored({ name: "On call", channel: { type: "pager", code: "42" } });
    expect([rendered.part("held-value").querySelector("code")!.textContent, rendered.parts("select")]).toEqual(['{"type":"pager","code":"42"}', []]);
    await rendered.enter(rendered.part("input"), "Night");
    await rendered.click(rendered.part("submit"));
    expect(sent(rendered)).toEqual([{ name: "Night" }]);
  });

  it("keeps what another variant held when its record is read again", async () => {
    const query = recordQuery([editing()], "/api/routes", routeSchema);
    rendered = await render({
      path: "/routes/7",
      collections: { "/api/routes": [{ id: 7, channel: { type: "email", to: "a@acme.example" } }] },
      pages: { "/routes/{id}": { title: "Route", children: [{ ...query, query: { ...(query.query as object), reloadOn: ["focus"] } }] } },
    } as never);
    const chooser = () => rendered!.part("select");
    await rendered.choose(chooser(), "Web address");
    await rendered.enter(rendered.parts("input")[1]!, "https://acme.example");
    await rendered.choose(chooser(), "E-mail");
    await fetch("/api/routes/7", { method: "PATCH", body: JSON.stringify({ channel: { to: "b@acme.example" } }) });
    await act(async () => window.dispatchEvent(new Event("focus")));
    await rendered.settle();
    expect(values(rendered)[1]).toBe("b@acme.example");
    await rendered.choose(chooser(), "Web address");
    expect(values(rendered)[1]).toBe("https://acme.example");
  });

  const smsModel = { type: "object", required: ["type", "to"], additionalProperties: false, properties: { type: { const: "sms" }, to: { type: "string" } } };
  const addressed = { anyOf: [emailModel, smsModel] };
  const sharingTo = {
    ...union,
    variants: [variant("email", "E-mail", emailModel, [input("to", "Address")]), variant("sms", "Text message", smsModel, [input("to", "Number")])],
  };
  const pageSchema = { type: "object", properties: { channel: addressed } };
  const inRows = { type: "repeater", property: "pages", label: "Pages", description: null, labels: [], keyed: false, model: pageSchema, fields: [sharingTo], groups: [] };
  it.each([
    ["the record", pageSchema, sharingTo, "/body/channel/to", false],
    ["a repeater's row", { type: "object", properties: { pages: { type: "array", items: pageSchema } } }, inRows, "/body/pages/0/channel/to", true],
  ])("forgets what a write refused beneath it in %s once another variant is chosen", async (_where, schema, field, pointer, rows) => {
    const issues = [{ pointer, keyword: "format", params: { format: "email" } }];
    const refusal = { type: "about:blank", title: "Bad Request", status: 400, detail: "The request is not valid.", code: "ERR_INPUT_INVALID", data: { issues } };
    rendered = await render({ path: "/", answers: { "/api/routes": () => json(refusal, 400) }, pages: { "/": { title: "Routes", children: [form(schema, [field])] } } } as never);
    const chooser = () => rendered!.part("select");
    const shownErrors = () => rendered!.parts("field-error").map((each) => each.textContent);
    if (rows) await rendered.click(rendered.part("entry-add"));
    await rendered.choose(chooser(), "E-mail");
    await rendered.enter(rendered.part("input"), "ops");
    await rendered.click(rendered.part("submit"));
    expect(shownErrors()).toHaveLength(1);
    await rendered.choose(chooser(), "Text message");
    expect(shownErrors()).toEqual([]);
    await rendered.choose(chooser(), "E-mail");
    expect([values(rendered), shownErrors()]).toEqual([["ops"], []]);
  });

  it("forgets what a write refused beneath a nested union once its variant changes, another variant holding a text field there", async () => {
    const target = (kind: string) => ({ type: "object", required: ["kind", "to"], additionalProperties: false, properties: { kind: { const: kind }, to: { type: "string" } } });
    const textModel = { type: "object", required: ["type", "target"], additionalProperties: false, properties: { type: { const: "email" }, target: { type: "string" } } };
    const nestedModel = { type: "object", required: ["type", "target"], additionalProperties: false, properties: { type: { const: "webhook" }, target: { anyOf: [target("mail"), target("phone")] } } };
    const nested = {
      ...union,
      property: "target",
      label: "Target",
      discriminator: "kind",
      variants: [variant("mail", "Mail", target("mail"), [input("to", "Address")]), variant("phone", "Phone", target("phone"), [input("to", "Number")])],
    };
    const field = { ...union, variants: [variant("email", "E-mail", textModel, [input("target", "Target")]), variant("webhook", "Web address", nestedModel, [nested])] };
    const schema = { type: "object", properties: { channel: { anyOf: [textModel, nestedModel] } } };
    const issues = [{ pointer: "/body/channel/target/to", keyword: "format", params: { format: "email" } }];
    const refusal = { type: "about:blank", title: "Bad Request", status: 400, detail: "The request is not valid.", code: "ERR_INPUT_INVALID", data: { issues } };
    rendered = await render({ path: "/", answers: { "/api/routes": () => json(refusal, 400) }, pages: { "/": { title: "Routes", children: [form(schema, [field])] } } } as never);
    const shownErrors = () => rendered!.parts("field-error").map((each) => each.textContent);
    await rendered.choose(rendered.part("select"), "Web address");
    await rendered.choose(rendered.parts("select")[1]!, "Mail");
    await rendered.enter(rendered.part("input"), "ops");
    await rendered.click(rendered.part("submit"));
    expect(shownErrors()).toHaveLength(1);
    await rendered.choose(rendered.parts("select")[1]!, "Phone");
    await rendered.choose(rendered.parts("select")[1]!, "Mail");
    expect([values(rendered), shownErrors()]).toEqual([["ops"], []]);
  });

  it("is entered in each row of a repeater by itself", async () => {
    const page = { type: "object", properties: { name: { type: "string" }, channel } };
    const pages = { type: "repeater", property: "pages", label: "Pages", description: null, labels: [], keyed: false, model: page, fields: [union], groups: [] };
    rendered = await show(form({ type: "object", properties: { pages: { type: "array", items: page } } }, [pages]));
    await rendered.click(rendered.part("entry-add"));
    await rendered.click(rendered.part("entry-add"));
    await rendered.choose(rendered.parts("select")[1], "E-mail");
    await rendered.click(rendered.part("submit"));
    expect([sent(rendered), rendered.parts("field-error").map((each) => each.textContent)]).toEqual([[], ["Is required"]]);
    await rendered.enter(rendered.part("input"), "a@acme.example");
    await rendered.click(rendered.part("submit"));
    expect(sent(rendered)).toEqual([{ pages: [{}, { channel: { type: "email", to: "a@acme.example" } }] }]);
  });
});
