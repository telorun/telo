import { isExtraction, type ExtractionDocument } from "@telorun/codec";
import { describe, expect, it } from "vitest";
import { create } from "../src/extraction-controller.js";
import { createHtmlExtraction } from "../src/html-code.js";
import type { Parsed } from "../src/html-node.js";

const bytes = (text: string): ExtractionDocument => ({
  content: new TextEncoder().encode(text),
  charset: null,
  baseUrl: null,
});

const fields = { title: { selector: "h1", type: "text" as const } };

describe("the HTML extraction of a document's bytes", () => {
  it("reads what the resource reads from the parsed page", async () => {
    const resource = await create({ kind: "Html.Extraction", metadata: { name: "page" }, fields });
    expect(isExtraction(resource)).toBe(true);
    expect(resource.settings()).toEqual({ fields });
    expect(resource.mediaTypes()).toEqual(["text/html", "application/xhtml+xml"]);
    const parsed: Parsed = {
      nodes: [{ type: "element", tag: "h1", attrs: {}, children: [{ type: "text", text: "Tea" }] }],
    };
    expect(await resource.extract(bytes("<h1>Tea</h1>"))).toEqual({
      outcome: "extracted",
      fields: (await resource.invoke({ document: parsed })).fields,
    });
  });

  it("answers a failed field with its path and selector", async () => {
    const extraction = createHtmlExtraction({
      fields: { page: { selector: "body", fields: { title: { selector: "h1", type: "text" } } } },
    });
    expect(await extraction.extract(bytes("<p>no title</p>"))).toMatchObject({
      outcome: "fieldFailed",
      field: "page.title",
      selector: "h1",
    });
  });

  it("throws what is not an outcome as raised", async () => {
    const extraction = createHtmlExtraction({ fields: { title: { selector: "div[", type: "text" } } });
    await expect(extraction.extract(bytes("<div></div>"))).rejects.toThrow("Expected attribute name");
  });
});
