// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { prepareWindow } from "../../../ui-react/nodejs/src/contract/interpreter.js";
import { MultiSelect, Select } from "../src/controls/select.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const shared = { id: "status", size: "md" as const, invalid: false, required: false, disabled: false, loading: false, hasMore: false, part: "select" as const, open: true, placeholder: "Pick", onOpenChange() {}, onChange() {} };
const options = [{ key: "done", label: "Done", hint: "Nothing left to do" }];

/** What the chosen entry is named and described by, through the relations it declares. */
const described = (entry: Element) => ["aria-labelledby", "aria-describedby"].map((attribute) => document.getElementById(entry.getAttribute(attribute) ?? "")?.textContent);

describe("an option's hint", () => {
  it.each<[string, ReactElement]>([
    ["Select", createElement(Select, { ...shared, options, value: "done", noneLabel: "None" })],
    ["MultiSelect", createElement(MultiSelect, { ...shared, options, value: ["done"] })],
  ])("is drawn under the label in a %s's list, and never in its trigger", async (_name, control) => {
    prepareWindow(window);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(control));
    const entry = [...document.querySelectorAll('[data-telo-part="select-item"]')].at(-1)!;
    expect(entry.querySelector('[data-telo-part="option-hint"]')?.textContent).toBe("Nothing left to do");
    expect(described(entry)).toEqual(["Done", "Nothing left to do"]);
    expect(document.getElementById("status")!.textContent).toBe("Done");
  });
});
