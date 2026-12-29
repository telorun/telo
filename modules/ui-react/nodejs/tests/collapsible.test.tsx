// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { boundTo } from "./delegated-support.js";
import { address, navigateTo, queryNode } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const text = (words: string) => ({ type: "text", text: words, fill: false });
const answered = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
const reading = queryNode({ content: [text("12 waiting")] }, { id: "queue", url: address("/api/queue", {}, { region: boundTo("query", "region") }), query: { region: { type: "string" } }, schema: { type: "object" } });
const go = (region: string) => ({ type: "link", text: region, to: navigateTo(address("/", {}, { region: { value: region } })) });
const show = async (open: boolean, content: unknown = reading) =>
  (rendered = await render({
    path: "/",
    answers: { "/api/queue": answered },
    pages: { "/": { title: "Home", children: [{ type: "collapsible", text: "Queues", open, fill: false, children: [content] }, go("North"), go("South")] as never } },
  }));

const reads = () => rendered!.requests.filter((each) => each.startsWith("GET /api/queue"));
const toggle = () => rendered!.part("collapsible-toggle");

describe("a collapsible", () => {
  it("reads nothing until it is first opened, and folded again keeps what it drew and catches up with one read", async () => {
    await show(false);
    expect([reads(), rendered!.parts("text")]).toEqual([[], []]);
    await rendered!.click(toggle());
    const drawn = rendered!.part("text");
    expect([reads(), drawn.textContent]).toEqual([["GET /api/queue"], "12 waiting"]);
    await rendered!.click(toggle());
    for (const link of rendered!.parts("link").slice(-2)) await rendered!.click(link);
    expect([reads().length, rendered!.part("collapsible-content").hidden]).toEqual([1, true]);
    await rendered!.click(toggle());
    expect([reads().slice(1), rendered!.part("text") === drawn]).toEqual([["GET /api/queue?region=South"], true]);
  });

  it("opened after an interval has passed reads at once, not at the next tick", async () => {
    const everyFew = queryNode({ content: [text("12 waiting")] }, { id: "queue", url: address("/api/queue"), schema: { type: "object" }, reloadEvery: 400 });
    await show(true, everyFew);
    await rendered!.click(toggle());
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(reads().length).toBe(1);
    await rendered!.click(toggle());
    expect(reads().length).toBe(2);
  });

  it("is a heading holding the button that says whether its content is shown", async () => {
    await show(true);
    const heading = rendered!.part("collapsible-heading");
    expect([heading.tagName, toggle().parentElement === heading, toggle().textContent, toggle().getAttribute("aria-expanded")]).toEqual(["H3", true, "Queues", "true"]);
    expect(document.getElementById(toggle().getAttribute("aria-controls")!)).toBe(rendered!.part("collapsible-content"));
    await rendered!.click(toggle());
    expect([toggle().getAttribute("aria-expanded"), rendered!.part("collapsible").dataset.state]).toEqual(["false", "closed"]);
  });
});
