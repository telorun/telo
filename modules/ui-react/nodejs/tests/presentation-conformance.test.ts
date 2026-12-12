import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { presentValue, type TextEnvironment } from "../src/browser/presented-text.js";
import { formatKeyed, formatText, type WireText } from "../src/browser/texts.js";
import { UI_SET, uiTexts, wireText } from "./ui-texts.js";

interface Row {
  name: string;
  value: unknown;
  present?: unknown;
  labels?: { value: unknown; label: string }[];
  text: string;
}

/** `ui`'s conformance rows: the text a value is drawn as. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/presentation.json", import.meta.url), "utf8")) as { rows: Row[] };

/** The row's titles and labels, which are plain text in the file, as the texts a server sends. */
function wired(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(wired);
  if (node === null || typeof node !== "object") return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, (key === "title" || key === "label") && typeof value === "string" ? wireText(value) : key === "value" ? value : wired(value)]),
  );
}

const texts = uiTexts();
const env: TextEnvironment = {
  say: (key, values) => formatKeyed(texts, UI_SET, key, values),
  text: (text: WireText) => formatText(texts, text, {}),
};

describe("presentation.json", () => {
  it.each(rows)("$name", (row) => {
    expect(presentValue(row.value, wired(row.present) as never, wired(row.labels) as never, env)).toBe(row.text);
  });
});
