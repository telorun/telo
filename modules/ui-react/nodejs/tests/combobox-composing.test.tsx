// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Combobox } from "../src/browser/controls/combobox.js";
import type { ComboboxProps } from "../src/contract/ui-react-controls.js";
import { prepareWindow } from "../src/contract/interpreter.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("Combobox while an input method is composing", () => {
  it("leaves the keys to the input method: nothing is picked, moved or taken back", async () => {
    prepareWindow(window);
    const reported: unknown[] = [];
    const props: ComboboxProps = {
      size: "md",
      id: "search",
      invalid: false,
      required: false,
      disabled: false,
      placeholder: "Search",
      value: "",
      open: true,
      groups: [{ key: "status", entries: [{ key: "open", label: "Open" }] }],
      highlighted: "open",
      onChange() {},
      onOpenChange() {},
      onHighlight: (key) => reported.push(["highlight", key]),
      onPick: (key) => reported.push(["pick", key]),
      onBackspace: () => reported.push(["backspace"]),
    };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(createElement(Combobox, props)));
    const box = document.getElementById("search")!;
    const press = (key: string) => act(async () => void box.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true })));
    for (const key of ["Enter", "ArrowDown", "Backspace"]) await press(key);
    expect(reported).toEqual([]);
  });
});
