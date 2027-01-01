// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { listColumn, listingNode, todos } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

describe("a card", () => {
  it("is drawn as part `card` holding its children, a listing or a list directly in it drawing no frame of its own", async () => {
    const list = { type: "list", rows: { value: [{ id: 1 }] }, rowActionsDisplay: "auto", columns: [listColumn("Id", { value: { value: 1 } })] };
    const listing = listingNode({ columns: [] });
    const children = [{ type: "card", press: null, children: [listing, list, { type: "stack", children: [list] }] }, list];
    rendered = await render({ path: "/", collections: { "/api/todos": todos }, pages: { "/": { title: "Home", children } } });
    expect(rendered.parts("card")).toHaveLength(1);
    expect([...rendered.part("card").children].map((child) => child.getAttribute("data-telo-part"))).toEqual(["listing", "list", "stack"]);
    expect(rendered.parts("table-frame").map((frame) => frame.getAttribute("data-embedded"))).toEqual(["true", "true", null, null]);
  });
});
