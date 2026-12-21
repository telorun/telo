import { describe, expect, it } from "vitest";
import { create } from "../src/extraction-controller.js";
import { extractFields, isExtraction } from "../src/html-code.js";
import type { Parsed } from "../src/html-node.js";

const document: Parsed = {
  nodes: [{ type: "element", tag: "h1", attrs: {}, children: [{ type: "text", text: "Tea" }] }],
};

describe("an extraction instance", () => {
  it("is recognised by its evaluated fields, which extract as the resource does", async () => {
    const fields = { title: { selector: "h1", type: "text" as const } };
    const instance = await create({ kind: "Html.Extraction", metadata: { name: "page" }, fields });
    expect(isExtraction(instance)).toBe(true);
    if (!isExtraction(instance)) return;
    expect(extractFields(instance.fields, document)).toEqual(await instance.invoke({ document }).then((r) => r.fields));
  });

  it("is not a value whose fields name no selector", () => {
    expect(isExtraction({ fields: { title: { type: "text" } } })).toBe(false);
    expect(isExtraction({ invoke: () => undefined })).toBe(false);
  });
});
