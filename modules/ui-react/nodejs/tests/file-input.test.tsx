// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { FileInput } from "../src/browser/controls/file-input.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("the built-in FileInput", () => {
  it("opens the picker with its filter and reports the files picked", async () => {
    const picked = new File(["a,b"], "accounts.csv", { type: "text/csv" });
    const asked: { accept: string; multiple: boolean }[] = [];
    const click = vi.spyOn(window.HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
      asked.push({ accept: this.accept, multiple: this.multiple });
      Object.defineProperty(this, "files", { value: [picked] });
      this.dispatchEvent(new window.Event("change"));
    });
    const onFiles = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    await act(async () => {
      createRoot(container).render(
        createElement(FileInput, {
          id: "control", size: "md", display: "dropzone", multiple: true, accept: "text/csv,.csv", files: [], chooseLabel: "Choose files",
          dropLabel: "Drop files here", dropping: false, invalid: false, required: false, disabled: false, onFiles, onChange: () => {},
        }),
      );
    });
    await act(async () => {
      (container.querySelector('[data-telo-part="files-dropzone"]') as HTMLElement).click();
    });
    click.mockRestore();
    expect(asked).toEqual([{ accept: "text/csv,.csv", multiple: true }]);
    expect(onFiles).toHaveBeenCalledWith([picked]);
  });
});
