// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { runVector, type VectorHost } from "../../../ui-react/nodejs/src/contract/interpreter.js";
import { Menu } from "../src/controls/menu.js";

const host = (container: HTMLElement): VectorHost => {
  const root = createRoot(container);
  return {
    render: (props) => root.render(createElement(Menu, { ...(props as object), children: createElement("button", { id: "add" }, "Add") } as never)),
    unmount: () => root.unmount(),
  };
};

describe("the Radix set's menu", () => {
  it("shows the reason of a disabled entry a touch taps, and stays open", async () => {
    const problems = await runVector({
      window,
      control: "Menu",
      base: { open: true, items: [{ key: "done", label: "Done", disabled: true, hint: "Not now" }] },
      vector: {
        name: "a touch tap",
        hold: ["open"],
        steps: [
          { press: { part: "menu-item" }, pointer: "touch" },
          { expect: { intents: [], present: [{ part: "menu" }], text: [{ of: { part: "tooltip" }, value: "Not now" }], describedBy: [{ of: { part: "menu-item" }, by: { part: "tooltip" } }] } },
        ],
      },
      host,
    });
    expect(problems).toEqual([]);
  });
});
