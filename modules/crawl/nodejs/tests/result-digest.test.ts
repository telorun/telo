import { describe, expect, it } from "vitest";
import { createHtmlExtraction } from "@telorun/html";
import { extractionParts, RESULT_KEYS, resultDigest } from "../src/result-digest.js";

// The digest decides whether a stored page record is reused; which keys it
// covers is the contract a recrawl rests on, so the list is pinned here.

const site = {
  name: "blog",
  seeds: { urls: ["https://blog.acme.example/"] },
  scope: { include: ["^https://blog\\.acme\\.example/"] },
  links: { selector: "main a[href]", follow: "!('sort' in link.url.query)" },
  pageTypes: [{ name: "article", match: { urls: ["/20[0-9][0-9]/"] }, handler: "Telo.Sequence/save" }],
  schedule: { every: "1h" },
  maxPages: 200,
  politeness: { delay: "2s" },
  client: "residential",
};

describe("the result digest", () => {
  it("covers exactly the keys a page's result depends on", () => {
    expect(RESULT_KEYS).toEqual(["scope", "links.selector", "links.follow", "links.filter", "links.inputs", "credential", "pageTypes", "render"]);
  });

  it("is unchanged by a schedule, budget, politeness or route edit", () => {
    const edited = { ...site, schedule: { every: "6h" }, maxPages: 5, politeness: { delay: "9s" }, client: "direct", seeds: { urls: [] } };
    expect(resultDigest(edited)).toBe(resultDigest(site));
  });

  it("changes with a selector, condition or page type edit, whatever the key order", () => {
    expect(resultDigest({ ...site, links: { ...site.links, selector: "a[href]" } })).not.toBe(resultDigest(site));
    expect(resultDigest({ ...site, links: { ...site.links, follow: "true" } })).not.toBe(resultDigest(site));
    expect(resultDigest({ ...site, pageTypes: [] })).not.toBe(resultDigest(site));
    expect(resultDigest({ pageTypes: site.pageTypes, links: { follow: site.links.follow, selector: site.links.selector }, scope: site.scope })).toBe(
      resultDigest(site),
    );
  });

  it("reads an HTML extraction as its fields alone, so a site from before the other formats keeps its digest", () => {
    const fields = { title: { selector: "h1", type: "text" as const } };
    const extraction = createHtmlExtraction({ fields });
    expect(extractionParts(extraction, extraction.settings())).toEqual({ extract: { fields } });
  });
});
