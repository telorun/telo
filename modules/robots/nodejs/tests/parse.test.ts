import { describe, expect, it } from "vitest";
import { durationNanos, writeUrlText } from "@telorun/sdk";
import { parseRobots } from "../src/parse.js";

describe("parseRobots", () => {
  it("reads groups with several user-agent lines, rules, comments and key case", () => {
    const rules = parseRobots(
      ["# all", "User-Agent: barbot", "user-agent: bazbot # two", "", "DISALLOW: /example/page.html", "Allow: /example/", "", "User-agent: *", "Disallow:"].join("\n"),
    );
    expect(rules.availability).toBe("available");
    expect(rules.groups).toEqual([
      { userAgents: ["barbot", "bazbot"], allow: ["/example/"], disallow: ["/example/page.html"], crawlDelay: null },
      { userAgents: ["*"], allow: [], disallow: [], crawlDelay: null },
    ]);
    expect(rules.ignored).toEqual([]);
  });

  it("opens a new group at a user-agent line that follows a rule", () => {
    const rules = parseRobots("User-agent: a\nDisallow: /x\nUser-agent: b\nDisallow: /y");
    expect(rules.groups.map((group) => group.userAgents)).toEqual([["a"], ["b"]]);
  });

  it("strips a BOM and reads CR, LF and CRLF line ends", () => {
    const rules = parseRobots("﻿User-agent: *\r\nDisallow: /a\rDisallow: /b\nAllow: /c");
    expect(rules.groups).toEqual([{ userAgents: ["*"], allow: ["/c"], disallow: ["/a", "/b"], crawlDelay: null }]);
  });

  it("collects what it does not use, with the line and why", () => {
    const rules = parseRobots(
      ["Disallow: /early", "User-agent: *", "Host: acme.example", "no separator here", "Crawl-delay: soon", "User-agent:", "Sitemap: /relative.xml"].join("\n"),
    );
    expect(rules.ignored).toEqual([
      { line: 1, text: "Disallow: /early", reason: "outside-group" },
      { line: 3, text: "Host: acme.example", reason: "unknown-directive" },
      { line: 4, text: "no separator here", reason: "no-separator" },
      { line: 5, text: "Crawl-delay: soon", reason: "invalid-value" },
      { line: 6, text: "User-agent:", reason: "invalid-value" },
      { line: 7, text: "Sitemap: /relative.xml", reason: "invalid-value" },
    ]);
  });

  it("reads sitemaps anywhere without ending a group, and crawl delays in seconds", () => {
    const rules = parseRobots(
      ["Sitemap: https://acme.example/sitemap.xml", "User-agent: a", "Sitemap: http://acme.example/other.xml", "User-agent: b", "Crawl-delay: 1.5", "Crawl-delay: 3"].join("\n"),
    );
    expect(rules.sitemaps.map((url) => writeUrlText(url as never))).toEqual([
      "https://acme.example/sitemap.xml",
      "http://acme.example/other.xml",
    ]);
    expect(rules.groups).toHaveLength(1);
    expect(durationNanos(rules.groups[0].crawlDelay as never)).toBe(1_500_000_000n);
    expect(rules.ignored).toEqual([{ line: 6, text: "Crawl-delay: 3", reason: "duplicate" }]);
  });

  it("reads only the first maxBytes and drops the line the limit cuts", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /one\nDisallow: /two-cut-here\n", 35);
    expect(rules.truncated).toBe(true);
    expect(rules.groups[0].disallow).toEqual(["/one"]);
    expect(parseRobots("User-agent: *\nDisallow: /a\n", 14).groups[0].disallow).toEqual([]);
    expect(parseRobots("User-agent: *\nDisallow: /a", 1000).truncated).toBe(false);
  });
});
