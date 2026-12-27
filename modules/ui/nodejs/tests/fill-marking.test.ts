import { describe, expect, it } from "vitest";
import { StackController, TextController } from "../src/index.js";
import { filledNode } from "../src/fill-marking.js";
import { prepareElements } from "../src/prepared-elements.js";
import { elementHost, perRequest } from "./element-host.js";

describe("filling", () => {
  it("marks every node between a filling node and the page, and none beside it", () => {
    const chat = { type: "chat", header: [{ type: "bar", start: [], center: [], end: [], fill: true }], fill: false };
    const split = {
      type: "split",
      aside: { actions: [{ type: "link", fill: false }], content: { type: "listing", fill: false } },
      content: { ...chat, fill: true },
      fill: false,
    };
    const heading = { type: "text", text: "Title", fill: false };
    expect(filledNode({ type: "stack", children: [heading, split], fill: false })).toMatchObject({
      type: "stack",
      fill: true,
      children: [
        { type: "text", fill: false },
        {
          type: "split",
          fill: true,
          aside: { actions: [{ fill: false }], content: { fill: false } },
          // The header is a box of its own: what fills inside it fills the chat no further.
          content: { type: "chat", fill: true, header: [{ type: "bar", fill: true }] },
        },
      ],
    });
  });

  it("fills no navigation bar from a filling node at its sides", () => {
    const bar = { type: "navbar", start: [], end: [{ type: "stack", children: [], fill: true }], navigation: { items: [] }, placement: { type: "header" }, fill: false };
    expect(filledNode(bar)).toMatchObject({ fill: false, end: [{ fill: true }] });
  });

  it("decides a form's write answers in boxes of their own", () => {
    const form = {
      type: "form",
      onSubmit: { result: { type: "stack", children: [{ type: "text", text: "Done", fill: true }], fill: false }, failure: { type: "text", text: "No", fill: false } },
      autosave: null,
      fill: false,
    };
    expect(filledNode(form)).toMatchObject({ fill: false, onSubmit: { result: { fill: true }, failure: { fill: false } }, autosave: null });
  });

  it("marks nothing for a filling element a condition leaves out", async () => {
    const { ctx } = elementHost();
    const text = (name: string, fields: Record<string, unknown>) => TextController.create({ kind: "Ui.Text", metadata: { name }, text: name, ...fields } as never, ctx);
    const children = [await text("Gone", { fill: true, when: perRequest(() => false) }), await text("Kept", {})];
    const stack = await StackController.create({ kind: "Ui.Stack", metadata: { name: "stack" }, children } as never, ctx);
    const elements = await prepareElements([stack], { at: "/children", roots: {}, where: "the page" }, ctx);
    expect(await elements.deliver({ request: { headers: {} } })).toEqual([
      { type: "stack", children: [{ type: "text", text: "Kept", fill: false }], press: null, fill: false },
    ]);
  });
});
