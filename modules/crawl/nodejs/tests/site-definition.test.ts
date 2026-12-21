import { describe, expect, it } from "vitest";
import { parse, type CollectionTag, type ScalarTag } from "yaml";
import { siteDocument, type SiteDefinition } from "../src/site-definition.js";

// A saved site's issues are reported at pointers into its definition, read off
// the document the definition is rendered as: the two must agree pointer for
// pointer. Tested on the rendering itself, since an operation only shows the
// pointers of the issues it finds, never the document.

/** Reads a tagged scalar as `{ tag, value }`, so a test sees which tag the rendering wrote. */
const tagged = (tag: string): ScalarTag => ({ tag, resolve: (value: string) => ({ tag, value }) }) as unknown as ScalarTag;
const customTags: (ScalarTag | CollectionTag)[] = [tagged("!cel"), tagged("!literal")];

const definition: SiteDefinition = {
  name: "blog",
  seeds: { urls: ["https://blog.acme.example/"], sitemapsFromRobots: true },
  scope: { include: ["^https://blog\\.acme\\.example/"] },
  maxPages: 200,
  links: { selector: "main a[href]", follow: "!('sort' in link.query)", filter: "noise", inputs: { instructions: "Skip ${{ tags }}" } },
  credential: "partner",
  client: "residential",
  schedule: { every: "3600s" },
  pageTypes: [
    {
      name: "article",
      match: { urls: ["/20[0-9][0-9]/"], when: "page.depth > 0" },
      extract: { fields: { title: { selector: "h1", type: "text" } } },
      handler: "article",
    },
    { name: "other" },
  ],
};

/** Every leaf of a plain JSON value, by JSON Pointer. */
function leaves(value: unknown, pointer = ""): Map<string, unknown> {
  const found = new Map<string, unknown>();
  if (value !== null && typeof value === "object" && !("tag" in (value as object))) {
    for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
      for (const [inner, leaf] of leaves(member, `${pointer}/${key}`)) found.set(inner, leaf);
    }
  } else {
    found.set(pointer, value);
  }
  return found;
}

describe("a saved site's document", () => {
  const document = parse(siteDocument(definition), { customTags }) as Record<string, unknown>;
  const written = leaves(document);

  it("holds every value of the definition at the definition's own pointer", () => {
    const stood = new Set(["/links/filter", "/credential", "/client", "/pageTypes/0/handler"]);
    const conditions = new Set(["/links/follow", "/pageTypes/0/match/when"]);
    for (const [pointer, value] of leaves(definition)) {
      if (stood.has(pointer)) expect(written.has(pointer), pointer).toBe(false);
      else if (conditions.has(pointer)) expect(written.get(pointer), pointer).toEqual({ tag: "!cel", value });
      else if (pointer === "/links/inputs/instructions") expect(written.get(pointer), pointer).toEqual({ tag: "!literal", value });
      else expect(written.get(pointer), pointer).toEqual(value);
    }
  });

  it("adds only the site's kind and each extraction's kind", () => {
    const added = [...written.keys()].filter((pointer) => !leaves(definition).has(pointer));
    expect(added).toEqual(["/kind", "/pageTypes/0/extract/kind"]);
    expect([document.kind, (document.pageTypes as any[])[0].extract.kind]).toEqual(["Self.Site", "Html.Extraction"]);
  });
});
