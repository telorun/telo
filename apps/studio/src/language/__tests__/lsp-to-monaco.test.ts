import { describe, expect, it } from "vitest";
import { toCompletionItem } from "../lsp-to-monaco";
import { fakeMonaco } from "./fake-monaco";

describe("toCompletionItem", () => {
  it("carries additional text edits as Monaco ranges", () => {
    const { monaco } = fakeMonaco();
    const item = toCompletionItem(
      monaco,
      {
        label: "Web.Server",
        additionalTextEdits: [
          { range: { start: { line: 3, character: 0 }, end: { line: 3, character: 0 } }, newText: "listen: {}\n" },
        ],
      },
      { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
    );
    expect(item.additionalTextEdits).toEqual([
      { range: { startLineNumber: 4, startColumn: 1, endLineNumber: 4, endColumn: 1 }, text: "listen: {}\n" },
    ]);
  });
});
