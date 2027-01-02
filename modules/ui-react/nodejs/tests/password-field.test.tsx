// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { formNode } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  window.sessionStorage.clear();
});

const text = { type: "string" };
const password = { type: "string", format: "password" };
const credentials = { type: "object", required: ["login", "secret"], properties: { login: text, secret: password } };
const schema = { type: "object", properties: { credentials, password } };

const input = (property: string, autocomplete?: string) => ({ type: "input", property, label: property, control: "auto", ...(autocomplete ? { autocomplete } : {}) });

/** A form keeping its values in the address and the session store, one password nested in an object field. */
const form = () =>
  formNode("/unused", {
    id: "Test/signIn",
    schema,
    record: null,
    fields: [{ type: "object", property: "credentials", label: "credentials", model: credentials, fields: [input("login", "username"), input("secret", "current-password")], groups: [] }],
    // A state record never lists a password property of its own; the nested one is the renderer's to leave out.
    state: { key: "signIn", address: true, store: { type: "session" }, fields: ["credentials"] },
  });

const show = (node: unknown, options: Partial<Parameters<typeof render>[0]> = {}) =>
  render({ path: "/", pages: { "/": { title: "Sign in", children: [node] } } as never, ...options });

const boxes = (r: Rendered) => r.parts("input") as HTMLInputElement[];
const kept = () => window.sessionStorage.getItem("telo.ui:/:v:signIn");

describe("a password", () => {
  it("inside a kept record stays out of the address and the store, the rest of it kept and read back", async () => {
    rendered = await show(form());
    await rendered.enter(boxes(rendered)[0], "ada");
    await rendered.enter(boxes(rendered)[1], "correct horse");
    expect(boxes(rendered)[1].type).toBe("password");
    expect(rendered.part("form").hasAttribute("autocomplete")).toBe(false);
    // Here, not in the contract's vectors: a control set published before the prop may ignore it.
    expect(boxes(rendered).map((box) => box.getAttribute("autocomplete"))).toEqual(["username", "current-password"]);
    expect(JSON.parse(kept()!).values).toEqual({ credentials: { login: "ada" } });
    expect(new URLSearchParams(window.location.search).get("_telo.v.signIn.credentials")).toBe('{"login":"ada"}');

    rendered.unmount();
    rendered = await show(form());
    expect(boxes(rendered).map((box) => box.value)).toEqual(["ada", ""]);
  });

  it("an earlier entry still holds is taken out of it as the form opens", async () => {
    window.sessionStorage.setItem("telo.ui:/:v:signIn", JSON.stringify({ v: 1, values: { credentials: { login: "ada", secret: "correct horse" } } }));
    rendered = await show(form());
    expect(boxes(rendered).map((box) => box.value)).toEqual(["ada", ""]);
    expect(JSON.parse(kept()!).values).toEqual({ credentials: { login: "ada" } });
  });

  it("is drawn by the built-in box where a theme's set draws text boxes and no password box", async () => {
    const TextInput = () => createElement("span", { "data-telo-part": "input", "data-themed": "true" });
    rendered = await show(formNode("/unused", { schema, record: null, fields: [input("password")], state: { address: false, store: { type: "memory" }, fields: [] } }), {
      controls: { stylesheets: {}, sets: [{ module: "/set.js", exports: ["TextInput"] }] },
      loadModule: async () => ({ TextInput }),
    });
    const [box] = boxes(rendered);
    expect([box.tagName, box.type, box.dataset.themed]).toEqual(["INPUT", "password", undefined]);
  });

  it("is shown and masked again by the eye in its box, which says what it does next", async () => {
    rendered = await show(formNode("/unused", { schema, record: null, fields: [input("password")], state: { address: false, store: { type: "memory" }, fields: [] } }));
    await rendered.enter(boxes(rendered)[0], "correct horse");
    const eye = () => rendered!.part("field-reveal");
    const now = () => [boxes(rendered!)[0].type, eye().getAttribute("aria-label"), eye().textContent, boxes(rendered!)[0].value];
    expect(now()).toEqual(["password", "Show password", "", "correct horse"]);
    await rendered.click(eye());
    expect(now()).toEqual(["text", "Hide password", "", "correct horse"]);
    await rendered.click(eye());
    expect(now()).toEqual(["password", "Show password", "", "correct horse"]);
  });
});
