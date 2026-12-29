// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { loadFixtureComponents, render, type Page, type Rendered } from "./harness.js";
import { address, component, listingNode, queryNode, todos } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

// Imported before any test renders: an import begun inside a render can outlast the turns `render` waits for.
const fixtureLayouts = (await import("../../tests/__fixtures__/components/nodejs/src/layouts.js")) as Record<string, unknown>;

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

const documentAt = (id: unknown) => address("/api/documents/{id}", { id });
const show = (path: string, page: Page, more: Partial<Parameters<typeof render>[0]> = {}) =>
  render({ path, prefix: "/admin", loadModule: loadFixtureComponents, pages: { "/documents/{id}": page }, ...more });
const given = (name: string) => [...document.querySelectorAll('[data-fixture="notepad"]')].map((each) => each.getAttribute(`data-${name}`));

describe("a placed component", () => {
  it("is given a declared address as its app-relative text, and its new text as the page's address changes", async () => {
    const follow = { type: "link", text: "Next", to: { type: "navigate", href: address("/documents/7") } };
    rendered = await show("/documents/a%20b%2Fc", { title: "Document", children: [component("Notepad", { url: documentAt(boundTo("params", "id")) }), follow] });
    expect(given("url")).toEqual(["/api/documents/a%20b%2Fc"]);
    await rendered.click(rendered.parts("link").find((each) => each.textContent === "Next") as HTMLElement);
    expect(given("url")).toEqual(["/api/documents/7"]);
  });

  it("filling the room is drawn in a part marked filling", async () => {
    rendered = await show("/documents/7", { title: "Document", children: [{ ...component("Notepad"), fill: true }] });
    expect(rendered.part("component").getAttribute("data-fill")).toBe("true");
  });

  it("in a table cell is given the `project` of the page's address beside the record", async () => {
    const cell = component("Notepad", { project: boundTo("query", "project"), url: documentAt(boundTo("row", "id")) });
    const listing = listingNode({ query: { project: { type: "string" } }, create: null, edit: null, delete: false, columns: [{ type: "component", header: "Notes", cell, labels: [] }] });
    rendered = await show("/documents/7?project=north", { title: "Tasks", children: [listing] }, { collections: { "/api/todos": todos } });
    expect([given("project"), given("url")]).toEqual([["north", "north"], ["/api/documents/1", "/api/documents/2"]]);
  });

  it("in a query's content is given the answer as `data`", async () => {
    const account = queryNode({ content: [component("Notepad", { project: boundTo("data", "email") })] });
    rendered = await show("/documents/7", { title: "Account", children: [account] }, { answers: { "/admin/api/account": () => new Response(JSON.stringify({ authorized: true, email: "ada" }), { headers: { "content-type": "application/json" } }) } });
    expect(given("project")).toEqual(["ada"]);
  });
});

describe("a component layout", () => {
  it("is given a declared address per record, each parameter encoded, and none where it does not resolve", async () => {
    const tiles = address("/api/tiles/{id}", { id: boundTo("row", "id") });
    const strip = { type: "component", module: { digest: "c".repeat(64), name: "layouts.js" }, export: "RecordStrip", abi: "ui_react_layouts-2", external: ["react"], stylesheets: [], props: { title: { value: "Tiles" }, tiles }, reads: {} };
    const records = [{ id: "", text: "First" }, { id: "a b/c", text: "Second" }];
    const listing = listingNode({ schema: { type: "object", properties: { id: { type: "string" }, text: { type: "string" } } }, rowStyle: undefined, create: null, edit: null, delete: false, layout: strip });
    rendered = await show("/documents/7", { title: "Tiles", children: [listing] }, { loadModule: async () => fixtureLayouts, collections: { "/api/todos": records } });
    expect([...document.querySelectorAll('[data-fixture="chip"]')].map((chip) => chip.getAttribute("data-tiles"))).toEqual([null, "/api/tiles/a%20b%2Fc"]);
  });
});
