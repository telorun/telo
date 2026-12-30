// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { loadFixtureComponents, render, type Page, type Rendered } from "./harness.js";
import { address, component, editFormNode, formNode, listingNode, navigateTo, queryNode, recordQuery, todos } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const email = { type: "value", value: boundTo("data", "email"), present: { type: "string" } };
const account = queryNode({ content: [email] }, { reloadOn: ["focus"] });
const done = { type: "link", text: "Done", to: navigateTo(address("/done")) };

/** A page of tab A holding `first` over tab B holding `second`, A chosen. */
const tabbed = (first: Page["children"], second: Page["children"], more: Partial<Parameters<typeof render>[0]> = {}) =>
  render({
    path: "/tabs/7",
    loadModule: loadFixtureComponents,
    ...more,
    pages: {
      "/tabs/{id}": { title: "Tabs", children: [{ type: "tabs", fill: false, tabs: [{ key: "a", text: "A", children: first }, { key: "b", text: "B", children: second }] }, done] },
      "/done": { title: "Done", children: [{ type: "text", text: "The done page" }] },
    },
  });
const choose = (tab: "A" | "B") => rendered!.click(rendered!.parts("tab").find((each) => each.textContent === tab) as HTMLElement);
const inSight = (part: string) => rendered!.parts(part).filter((each) => each.closest("[hidden]") === null);
const texts = (part: string) => inSight(part).map((each) => each.textContent);
const inputs = () => inSight("input") as HTMLInputElement[];
const question = () => document.querySelector('[data-surface="confirmation"]');
const reads = (path: string) => rendered!.requests.filter((request) => request.startsWith(`GET ${path}`)).length;
const focusWindow = () => act(async () => void window.dispatchEvent(new Event("focus")));

describe("a tab once chosen", () => {
  it("keeps its form's input while another is shown, asking nothing until the page is left", async () => {
    rendered = await tabbed([formNode()], [{ type: "text", text: "Beside" }]);
    await rendered.enter(rendered.part("input"), "Half written");
    await choose("B");
    expect([question(), texts("text"), inputs()]).toEqual([null, ["Beside"], []]);
    await choose("A");
    expect([question(), inputs()[0].value]).toEqual([null, "Half written"]);
    await rendered.click(rendered.part("link"));
    expect([question() === null, window.location.pathname]).toEqual([false, "/tabs/7"]);
  });

  it("keeps a component's state while another is shown, and still holds its unsaved input", async () => {
    rendered = await tabbed([component("Notepad")], [{ type: "text", text: "Beside" }]);
    const note = rendered.fixture("note") as HTMLInputElement;
    await rendered.enter(note, "Half written");
    await choose("B");
    await rendered.click(rendered.part("link"));
    expect(window.location.pathname).toBe("/tabs/7");
    await rendered.click(question()!.querySelector('[data-telo-part="cancel"]')!);
    await choose("A");
    expect([rendered.fixture("note") === note, note.value]).toEqual([true, "Half written"]);
  });
});

describe("what is out of sight", () => {
  it("starts no request in a tab never chosen", async () => {
    rendered = await tabbed([{ type: "text", text: "First" }], [account], { answers: { "/api/account": () => json({ authorized: true, email: "ada" }) } });
    await focusWindow();
    await rendered.settle();
    expect(reads("/api/account")).toBe(0);
    await choose("B");
    expect([reads("/api/account"), texts("value")]).toEqual([1, ["ada"]]);
  });

  it("reads nothing, and reads again once as it is shown, its last answer drawn until the new one is in", async () => {
    let arrived = (_response: Response) => {};
    rendered = await tabbed([account], [{ type: "text", text: "Beside" }], { answers: { "/api/account": () => json({ authorized: true, email: "ada" }) } });
    await choose("B");
    rendered.answer("/api/account", () => new Promise<Response>((resolve) => (arrived = resolve)));
    await focusWindow();
    await rendered.settle();
    expect(reads("/api/account")).toBe(1);
    await choose("A");
    expect([reads("/api/account"), texts("value")]).toEqual([2, ["ada"]]);
    await act(async () => arrived(json({ authorized: true, email: "grace" })));
    await rendered.settle();
    expect([reads("/api/account"), texts("value")]).toEqual([2, ["grace"]]);
  });

  it("gives an untouched field what the server holds as it is shown, and keeps a typed one", async () => {
    const task = { type: "object", properties: { text: { type: "string", title: "Task" }, notes: { type: "string", title: "Notes" } } };
    const fields = Object.entries(task.properties).map(([property, { title }]) => ({ type: "input", property, label: title, control: "auto" }));
    rendered = await tabbed([recordQuery([editFormNode("/api/todos", { schema: task, fields })])], [{ type: "text", text: "Beside" }], {
      collections: { "/api/todos": [{ id: 7, text: "Write the plan", notes: "By Friday" }] },
    });
    await rendered.enter(inputs()[0], "My plan");
    await choose("B");
    // Another session changes both; nothing in this page announces it.
    await fetch("/api/todos/7", { method: "PATCH", body: JSON.stringify({ text: "Their plan", notes: "By Monday" }) });
    await choose("A");
    expect(inputs().map((each) => each.value)).toEqual(["My plan", "By Monday"]);
  });

  it.each([
    ["the server cannot be reached", () => Promise.reject(new TypeError("offline")), "ERR_UI_REQUEST_FAILED"],
    ["the server answers a 5xx", () => json({ type: "about:blank", title: "Unavailable", status: 503, code: "ERR_STORE_DOWN" }, 503), "ERR_STORE_DOWN"],
  ])("keeps its form's input and a component's state, the failure beside them, when %s as it is shown", async (_name, respond, code) => {
    rendered = await tabbed([queryNode({ content: [formNode(), component("Notepad")] })], [{ type: "text", text: "Beside" }], { answers: { "/api/account": () => json({ authorized: true }) } });
    await rendered.enter(inputs()[0], "Half written");
    await rendered.enter(rendered.fixture("note"), "Half noted");
    await choose("B");
    rendered.answer("/api/account", respond);
    await choose("A");
    const note = rendered.fixture("note") as HTMLInputElement;
    expect([inputs()[0].value, note.value, note.closest("[style*='none']"), texts("value")[0]]).toEqual(["Half written", "Half noted", null, code]);
  });

  it("has a listing read its records again as it is shown", async () => {
    rendered = await tabbed([listingNode({ create: null, edit: null, delete: false })], [{ type: "text", text: "Beside" }], { collections: { "/api/todos": todos } });
    await choose("B");
    await fetch("/api/todos/1", { method: "PATCH", body: JSON.stringify({ text: "Their plan" }) });
    await choose("A");
    expect([reads("/api/todos?"), rendered.parts("table-row")[0].children[0].textContent]).toEqual([2, "Their plan"]);
  });
});
