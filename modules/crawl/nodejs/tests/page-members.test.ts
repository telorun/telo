import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

// Visit's handler-input and link-condition regions declare `page`'s members
// themselves, to type `document` by the crawler's media types. They must stay
// the members of the exported `Crawl.Page`.

type Json = Record<string, any>;

const docs: Json[] = parseAllDocuments(readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8"), {
  logLevel: "silent",
}).map((doc) => doc.toJS());

const named = (name: string): Json => {
  const found = docs.find((doc) => doc.metadata?.name === name);
  if (!found) throw new Error(`no document '${name}'`);
  return found;
};

const withoutDescriptions = (value: any): any => {
  if (Array.isArray(value)) return value.map(withoutDescriptions);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "description")
      .map(([key, entry]) => [key, withoutDescriptions(entry)]),
  );
};

const page = withoutDescriptions(named("Page").schema);
const visit = named("Visit").schema.properties;
const regions: Record<string, Json> = {
  inputs: withoutDescriptions(visit.inputs["x-telo-context"].properties.page),
  follow: withoutDescriptions(visit.follow["x-telo-context"].properties.page),
};

const apartFromDocument = (schema: Json): Json => {
  const { document: _document, ...properties } = schema.properties;
  return { ...schema, properties };
};

describe("Crawl.Visit page regions", () => {
  for (const [region, declared] of Object.entries(regions)) {
    it(`${region} declares the members of Crawl.Page apart from the document`, () => {
      expect(apartFromDocument(declared)).toEqual(apartFromDocument(page));
    });
  }

  it("types the document non-null Html.Parsed, nullable by media types only for the inputs", () => {
    expect(regions.follow.properties.document).toEqual({ $ref: "telo://Html/Parsed" });
    const { "x-telo-context-nullable-when": nullable, ...parsed } = regions.inputs.properties.document;
    expect(parsed).toEqual({ $ref: "telo://Html/Parsed" });
    expect(nullable.at).toBe("0/mediaTypes");
    expect(page.properties.document.anyOf).toContainEqual({ type: "null" });
  });
});
