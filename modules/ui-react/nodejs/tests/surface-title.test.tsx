// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type Page, type Rendered } from "./harness.js";
import { address, listingNode, openPageAt, pressOpening, queryNode, todos } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

const dismiss = { escape: true, outside: true, closeButton: true };
const surfaces = {
  dialog: { type: "dialog", size: "md", modal: true, dismiss },
  drawer: { type: "drawer", side: "end", size: "md", modal: true, dismiss },
  popover: { type: "popover", side: "bottom", align: "start", dismiss: { escape: true, outside: true } },
  inline: { type: "inline", dismiss: { escape: true, closeButton: true } },
  panel: { type: "panel", side: "end", size: "md", dismiss: { escape: true, closeButton: true } },
} as const;

const title = (text: string, more: Record<string, unknown> = {}) => ({ type: "text", style: "title", text, ...more });
const form = { type: "text", text: "The form" };

/** A listing whose `create` opens `/new`, that page holding these nodes. */
const show = async (children: Page["children"], surface: Record<string, unknown> = surfaces.dialog, options: { pageTitle?: string | null; answers?: Parameters<typeof render>[0]["answers"] } = {}) => {
  const pageTitle = options.pageTitle === undefined ? "New customer page" : options.pageTitle;
  rendered = await render({
    path: "/",
    collections: { "/api/todos": todos },
    answers: options.answers,
    pages: {
      "/": { title: "Todos", children: [listingNode({ create: pressOpening("create", surface), columns: [] })] },
      "/todos/new": { ...(pageTitle === null ? {} : { title: pageTitle }), children },
    },
  });
  await rendered.click(rendered.part("listing-create"));
  return rendered;
};

const open = () => document.querySelector<HTMLElement>('[data-telo-part="surface"]')!;
const headings = () => [...open().querySelectorAll('[data-telo-part="surface-title"]')].map((each) => each.textContent);
const named = () => document.getElementById(open().getAttribute("aria-labelledby")!)!;
/** The surface's own title elements, and what names it. */
const titled = () => ({ headings: headings(), name: named().textContent, held: named().hidden });

describe("the title of an opened page", () => {
  it.each(Object.entries(surfaces))("is the one the page writes, drawn once in a %s and naming it", async (type, surface) => {
    await show([title("New customer"), form], surface);
    expect(open().getAttribute("data-surface")).toBe(type);
    expect(titled()).toEqual({ headings: [], name: "New customer", held: false });
    expect([...open().querySelectorAll("h1, h2")].map((each) => each.textContent)).toEqual(["New customer"]);
  });

  it("is not drawn while the page loads, the surface named meanwhile by the page's title, out of sight", async () => {
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    const served = () => held.then(() => new Response(JSON.stringify({ specVersion: 2, bundle: "bundle-1", digest: "new", path: "/todos/new", lang: "en", query: {}, width: "contained", children: [] }), { headers: { "content-type": "application/json" } }));
    await show([], surfaces.dialog, { answers: { "/_telo/ui/page": ({ url }) => (url.searchParams.get("path") === "/todos/new" ? served() : new Response(JSON.stringify({ specVersion: 2, bundle: "bundle-1", digest: "home", path: "/", lang: "en", query: {}, width: "contained", children: [listingNode({ create: pressOpening("create"), columns: [] })] }), { headers: { "content-type": "application/json" } })) } });
    expect(titled()).toEqual({ headings: [], name: "New customer page", held: true });
    expect(rendered!.parts("surface-close")).toHaveLength(1);
    await act(async () => release());
    await rendered!.settle();
    expect(titled()).toEqual({ headings: ["New customer page"], name: "New customer page", held: false });
  });

  it("standing in a query's content is the only one: nothing else is drawn before the answer, and it names the surface after", async () => {
    let answer!: (response: Response) => void;
    const account = () => new Promise<Response>((resolve) => (answer = resolve));
    await show([queryNode({ content: [title("Account")], loading: [title("Loading")], failure: [] })], surfaces.dialog, { answers: { "/api/account": account } });
    expect(titled()).toEqual({ headings: [], name: "Loading", held: false });
    await act(async () => answer(new Response(JSON.stringify({ authorized: true }), { headers: { "content-type": "application/json" } })));
    await rendered!.settle();
    expect(titled()).toEqual({ headings: [], name: "Account", held: false });
  });

  it("standing only in a query's loading or failure is not the page's: the surface draws one", async () => {
    const node = queryNode({ content: [form], loading: [title("Loading")], failure: [title("Failed")] });
    await show([node], surfaces.dialog, { answers: { "/api/account": () => new Response("{}", { status: 500 }) } });
    expect(headings()).toEqual(["New customer page"]);
    expect(named().textContent).toBe("New customer page");
  });

  it("is skipped as a name while hidden, folded or on a tab not chosen, the name following the tab chosen", async () => {
    const tab = (key: string, children: unknown[]) => ({ key, text: key, children });
    await show([
      title("Hidden", { visible: { value: false } }),
      { type: "collapsible", text: "More", open: false, children: [title("Folded")] },
      { type: "tabs", size: null, tabs: [tab("Details", [title("Details of the customer")]), tab("Orders", [title("Orders of the customer")])] },
    ]);
    expect(titled()).toEqual({ headings: [], name: "Details of the customer", held: false });
    await rendered!.click(rendered!.parts("tab")[1]);
    expect(titled()).toEqual({ headings: [], name: "Orders of the customer", held: false });
  });

  it("hidden altogether leaves the surface its body and its close button, named out of sight", async () => {
    await show([title("Hidden", { visible: { value: false } }), form]);
    expect(titled()).toEqual({ headings: [], name: "New customer page", held: true });
    expect(rendered!.parts("surface-close")).toHaveLength(1);
  });

  it("is the built-in not-found page's heading, and the surface's own where the document fails to load", async () => {
    const link = (path: string) => ({ type: "link", text: path, to: openPageAt(address(path)) });
    rendered = await render({
      path: "/",
      pages: { "/": { title: "Home", children: [link("/gone"), link("/broken")] }, "/broken": { title: "Broken", children: [] } },
    });
    await rendered.click(rendered.parts("link")[0]);
    expect(titled()).toEqual({ headings: [], name: "Not found", held: false });
    await rendered.escape();
    rendered.answer("/_telo/ui/page", () => new Response("{}", { status: 500 }));
    await rendered.click(rendered.parts("link")[1]);
    expect(headings()).toEqual(["Broken"]);
  });
});
