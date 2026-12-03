// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { buttonOf, call, decisionSchema, formNode, listingNode, literals, todos } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const show = (children: unknown[]) =>
  render({ path: "/", required: ["text"], collections: { "/api/todos": todos }, pages: { "/": { title: "Todos", children: children as never } } });
const sizes = (elements: Element[]) => elements.map((element) => element.getAttribute("data-size"));
const layer = (part: string) => document.querySelector(`[data-telo-part="${part}"]`);

describe("the size a node holds", () => {
  it("reaches a form's controls and the layer a control opens", async () => {
    rendered = await show([{ ...formNode(), size: "lg" }]);
    await rendered.click(rendered.part("select"));
    expect([rendered.part("form").getAttribute("data-size"), rendered.part("select").getAttribute("data-size"), layer("select-content")?.getAttribute("data-size")]).toEqual(["lg", "lg", "lg"]);
  });

  it("reaches the menu a row action of the listing opens", async () => {
    rendered = await show([listingNode({ size: "sm", rowActionsDisplay: "menu" })]);
    await rendered.click(rendered.parts("row-menu")[0]);
    expect([rendered.part("listing").getAttribute("data-size"), rendered.parts("row-menu")[0].getAttribute("data-size"), layer("menu")?.getAttribute("data-size")]).toEqual(["sm", "sm", "sm"]);
  });

  it("is the listing's on its toolbar, pager, row actions and sort buttons", async () => {
    rendered = await show([listingNode({ size: "lg", rowActionsDisplay: "inline" })]);
    const parts = ["listing-create", "pager-prev", "pager-next", "row-edit", "row-delete", "table-sort"];
    expect(parts.map((part) => [part, sizes(rendered!.parts(part))])).toEqual(parts.map((part) => [part, rendered!.parts(part).map(() => "lg")]));
    expect(rendered.parts("row-edit").length).toBeGreaterThan(0);
  });

  it("is the one a button node's display carries, never the application's", async () => {
    const approve = call("/api/plans/p7/decisions", "Approve", decisionSchema, { inputs: literals({ id: "p7", decision: "approve", revision: 3 }) });
    rendered = await show([buttonOf(approve, { button: { type: "text", size: "xs" } })]);
    expect(rendered.part("button").getAttribute("data-size")).toBe("xs");
  });
});
