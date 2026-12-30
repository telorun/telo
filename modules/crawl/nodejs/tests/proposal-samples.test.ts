import { describe, expect, it } from "vitest";
import { unseenIssues } from "../src/proposal-samples.js";
import type { PreviewSample } from "../src/site-preview.js";

// The candidate is whatever a proposer answered, so it may hold page types that
// are no objects. Tested directly: a manifest cannot make a verification of such a
// candidate reach pages, since the definition check refuses it before any fetch.

const page: PreviewSample = {
  url: "https://records.acme.example/api/articles/1",
  request: null,
  status: 200,
  mediaType: "application/json",
  pageType: "article",
  followed: [],
  dropped: 0,
  excerpt: "{}",
};

describe("unseenIssues", () => {
  it("points at the page type of a candidate that also holds one that is no object", () => {
    const issues = unseenIssues({ name: "records", pageTypes: [null, { name: "article" }] }, [], [page]);
    expect(issues.map(({ pointer, code }) => [pointer, code])).toEqual([["/pageTypes/1", "CRAWL_PAGE_TYPE_UNSEEN"]]);
  });
});
