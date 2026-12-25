// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { render, type Rendered } from "./harness.js";
import { boundTo } from "./delegated-support.js";
import { address, asideOf, navigateTo } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

const text = (value: string) => ({ type: "text", text: value });
const layouts = {
  outer: { width: "full" as const, header: [text("Outer header")], aside: asideOf(text("Outer menu"), { collapse: { collapsed: false, state: null } }), footer: [text("Outer footer")] },
  inner: { header: [text("Inner header")], aside: asideOf(text("Inner menu"), { side: "end" }), footer: [text("Inner footer")] },
  other: { header: [text("Other header")], footer: [] },
};
const landing = { title: "Home", children: [{ type: "link", text: "Next", to: navigateTo(address("/two")) }] };
const pages = {
  "/": { ...landing, layouts: ["outer", "inner"] },
  "/two": { title: "Two", layouts: ["outer", "other"], children: [text("Second")] },
  "/one": { title: "One", layouts: ["outer"], children: [text("Single")] },
  "/bare": { title: "Bare", layouts: [], children: [text("Bare page")] },
};
const regions = (frame: Element) => [...frame.children].flatMap((child) => child.getAttribute("data-telo-part") ?? child.getAttribute("data-telo-region") ?? []);
const mains = () => rendered!.container.querySelectorAll("main").length;
const headers = () => rendered!.parts("header").map((header) => header.textContent);
const layoutRequests = () => rendered!.requests.filter((request) => request.includes("/_telo/ui/layout"));

describe("nested layouts", () => {
  it("draws a page bare, in one layout and in two, with one main landmark in each", async () => {
    rendered = await render({ path: "/bare", layouts, pages });
    expect([rendered.parts("app").length, rendered.parts("layout").length, mains(), headers()]).toEqual([1, 0, 1, []]);
    expect(layoutRequests()).toEqual([]);
    rendered.unmount();

    rendered = await render({ path: "/one", layouts, pages });
    expect([rendered.parts("layout").length, mains(), headers()]).toEqual([0, 1, ["Outer header"]]);
    rendered.unmount();

    rendered = await render({ path: "/", layouts, pages });
    const outer = rendered.part("app");
    const inner = rendered.part("layout");
    expect([rendered.parts("layout").length, mains(), headers()]).toEqual([1, 1, ["Outer header", "Inner header"]]);
    // The outer frame draws the inner one where it draws the page; only the inner holds main.
    expect(regions(outer)).toEqual(["header", "aside", "layout", "footer"]);
    expect(regions(inner)).toEqual(["header", "main", "aside", "footer"]);
    expect([outer.getAttribute("data-side"), inner.getAttribute("data-side")]).toEqual(["start", "end"]);
    // A layout's width insets its own header and footer; the page's applies to the page.
    expect(rendered.parts("header").map((header) => header.getAttribute("data-width"))).toEqual(["full", "contained"]);
    expect(rendered.part("page").getAttribute("data-width")).toBe("contained");
  });

  it("keeps the layouts two pages share mounted with their state, and draws the rest afresh", async () => {
    rendered = await render({ path: "/", layouts, pages });
    await rendered.click(rendered.parts("aside-toggle")[0]);
    expect(rendered.parts("aside")[0].getAttribute("data-state")).toBe("rail");
    const outerHeader = rendered.parts("header")[0];
    const innerHeader = rendered.parts("header")[1];

    await rendered.click(rendered.part("link"));
    expect(rendered.part("page").textContent).toContain("Second");
    expect(headers()).toEqual(["Outer header", "Other header"]);
    expect(rendered.parts("header")[0]).toBe(outerHeader);
    expect(rendered.parts("header")[1]).not.toBe(innerHeader);
    expect(rendered.parts("aside")[0].getAttribute("data-state")).toBe("rail");
    expect(mains()).toBe(1);
  });

  it("draws an address no page opens in the layouts of the 404 answer", async () => {
    rendered = await render({ path: "/nowhere", layouts, pages, notFoundLayouts: ["outer", "inner"] });
    expect(headers()).toEqual(["Outer header", "Inner header"]);
    expect(mains()).toBe(1);
    expect(rendered.part("page").getAttribute("data-state")).toBe("empty");
    expect(layoutRequests().sort()).toEqual(["GET /_telo/ui/layout?id=inner", "GET /_telo/ui/layout?id=outer"]);
  });

  it("revalidates every layout of the page, redrawing only the one whose digest changed", async () => {
    rendered = await render({ path: "/", layouts, pages });
    const outerHeader = rendered.parts("header")[0];
    const innerHeader = rendered.parts("header")[1];
    const before = layoutRequests().length;

    rendered.setLayout("inner", { ...layouts.inner, header: [text("Inner changed")] });
    await rendered.hello();
    await rendered.hello();

    expect(layoutRequests().slice(before).sort()).toEqual(["GET /_telo/ui/layout?id=inner", "GET /_telo/ui/layout?id=outer"]);
    expect(headers()).toEqual(["Outer header", "Inner changed"]);
    expect(rendered.parts("header")[0]).toBe(outerHeader);
    expect(rendered.parts("header")[1]).toBe(innerHeader);
  });

  it("keeps the shared layouts mounted and folded while an unknown address's 404 is awaited", async () => {
    let answer!: () => void;
    const notFoundHold = new Promise<void>((resolve) => (answer = resolve));
    rendered = await render({ path: "/", layouts, pages, notFoundLayouts: ["outer", "other"], notFoundHold });
    await rendered.click(rendered.parts("aside-toggle")[0]);
    const outerHeader = rendered.parts("header")[0];
    const outerAside = rendered.parts("aside")[0];
    expect(outerAside.getAttribute("data-state")).toBe("rail");

    await act(async () => {
      window.history.pushState(null, "", "/nowhere");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(rendered.part("page").getAttribute("data-state")).toBe("loading");
    expect(rendered.parts("header")[0]).toBe(outerHeader);
    expect(rendered.parts("aside")[0]).toBe(outerAside);
    expect(outerAside.getAttribute("data-state")).toBe("rail");

    answer();
    await rendered.hello();
    expect(headers()).toEqual(["Outer header", "Other header"]);
    expect(rendered.parts("header")[0]).toBe(outerHeader);
    expect(rendered.parts("aside")[0]).toBe(outerAside);
    expect(outerAside.getAttribute("data-state")).toBe("rail");
  });

  it("draws a 404 answer's width and query parameters on the page of an unknown address", async () => {
    rendered = await render({
      path: "/nowhere?x=hello",
      layouts,
      pages,
      notFoundLayouts: [],
      notFoundWidth: "contained",
      notFoundQuery: { x: { type: "string" } },
      notFound: [{ type: "value", value: boundTo("query", "x"), present: { type: "string" } }],
    });
    expect(rendered.part("page").getAttribute("data-width")).toBe("contained");
    expect(rendered.part("page").textContent).toContain("hello");
  });
});
