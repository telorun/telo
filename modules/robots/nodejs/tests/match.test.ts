import { describe, expect, it } from "vitest";
import { celDurationFromNanos } from "@telorun/sdk";
import { delayFor, isAllowed, normalizeOctets, patternMatches } from "../src/match.js";
import { parseRobots } from "../src/parse.js";

// RFC 9309 section 5.1.
const EXAMPLE = [
  "User-Agent: *",
  "Disallow: *.gif$",
  "Disallow: /example/",
  "Allow: /publications/",
  "",
  "User-Agent: foobot",
  "Disallow:/",
  "Allow:/example/page.html",
  "Allow:/example/allowed.gif",
  "",
  "User-Agent: barbot",
  "User-Agent: bazbot",
  "Disallow: /example/page.html",
  "",
  "User-Agent: quxbot",
  "",
].join("\n");

describe("the RFC 9309 example file", () => {
  const rules = parseRobots(EXAMPLE);
  it.each([
    ["foobot", "/example/page.html", true],
    ["foobot", "/example/allowed.gif", true],
    ["foobot", "/example/disallowed.gif", false],
    ["barbot", "/example/page.html", false],
    ["barbot", "/example/allowed.gif", true],
    ["BazBot", "/example/page.html", false],
    ["quxbot", "/example/page.html", true],
    ["otherbot", "/example/page.html", false],
    ["otherbot", "/other/a.gif", false],
    ["otherbot", "/publications/a.gif", true],
    ["otherbot", "/publications/a.html", true],
  ])("%s on %s is %s", (agent, path, expected) => {
    expect(isAllowed(rules, agent, path)).toBe(expected);
  });
});

describe("patternMatches (RFC 9309 section 2.2.3)", () => {
  it.each([
    ["/fish", ["/fish", "/fish.html", "/fish/salmon.html", "/fishheads", "/fish.php?id=anything"], ["/Fish.asp", "/catfish", "/?id=fish", "/desert/fish"]],
    ["/fish*", ["/fish", "/fishheads/yummy.html"], ["/Fish.asp", "/catfish"]],
    ["/fish/", ["/fish/", "/fish/?id=anything", "/fish/salmon.htm"], ["/fish", "/fish.html", "/Fish/Salmon.asp"]],
    ["/*.php", ["/filename.php", "/folder/filename.php?parameters", "/folder/any.php.file.html", "/filename.php/"], ["/", "/windows.PHP"]],
    ["/*.php$", ["/filename.php", "/folder/filename.php"], ["/filename.php?parameters", "/filename.php/", "/filename.php5", "/windows.PHP"]],
    ["/fish*.php", ["/fish.php", "/fishheads/catfish.php?parameters"], ["/Fish.PHP"]],
  ])("%s", (pattern, matching, other) => {
    for (const path of matching) expect(patternMatches(pattern, path), path).toBe(true);
    for (const path of other) expect(patternMatches(pattern, path), path).toBe(false);
  });
});

describe("percent-encoding equivalence (RFC 9309 section 2.2.2)", () => {
  it("gives equal octets one spelling", () => {
    expect(normalizeOctets("/foo/bar/ツ")).toBe("/foo/bar/%E3%83%84");
    expect(normalizeOctets("/foo/bar/%e3%83%84")).toBe("/foo/bar/%E3%83%84");
    expect(normalizeOctets("/foo/bar/%62%61%7A")).toBe("/foo/bar/baz");
  });

  it("spells the characters a URL parser escapes as the parser does, in a rule and in a target", () => {
    expect(normalizeOctets("/a{b}`^\"<>|[]")).toBe("/a%7Bb%7D%60%5E%22%3C%3E|[]");
    const rules = { availability: "available", sitemaps: [], ignored: [], truncated: false, groups: [{ userAgents: ["*"], allow: [], disallow: ["/a{b"], crawlDelay: null }] } as never;
    expect(isAllowed(rules, "foobot", new URL("http://acme.example/a{b").pathname)).toBe(false);
  });

  it("matches a rule written either way", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /foo/bar/ツ\nDisallow: /a/%62");
    expect(isAllowed(rules, "bot", "/foo/bar/%E3%83%84")).toBe(false);
    expect(isAllowed(rules, "bot", "/a/b")).toBe(false);
    expect(isAllowed(rules, "bot", "/foo/bar/%62")).toBe(true);
  });
});

describe("isAllowed", () => {
  it("lets the longest pattern win and allow win a tie", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /folder/\nAllow: /folder/page\nDisallow: /same\nAllow: /same");
    expect(isAllowed(rules, "bot", "/folder/page.html")).toBe(true);
    expect(isAllowed(rules, "bot", "/folder/other")).toBe(false);
    expect(isAllowed(rules, "bot", "/same")).toBe(true);
  });

  it("matches the path with its query, case-sensitively", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /*?session=\nDisallow: /Private");
    expect(isAllowed(rules, "bot", "/a?session=1")).toBe(false);
    expect(isAllowed(rules, "bot", "/a?x=1")).toBe(true);
    expect(isAllowed(rules, "bot", "/private")).toBe(true);
  });

  it("allows everything for an empty Disallow and for no matching group", () => {
    expect(isAllowed(parseRobots("User-agent: *\nDisallow:"), "bot", "/x")).toBe(true);
    expect(isAllowed(parseRobots("User-agent: other\nDisallow: /"), "bot", "/x")).toBe(true);
  });

  it("merges every group naming the crawler and reads the product token of its user agent", () => {
    const rules = parseRobots("User-agent: FooBot\nDisallow: /a\nUser-agent: *\nDisallow: /star\nUser-agent: foobot\nDisallow: /b");
    expect(isAllowed(rules, "foobot", "/a")).toBe(false);
    expect(isAllowed(rules, "foobot", "/b")).toBe(false);
    expect(isAllowed(rules, "foobot", "/star")).toBe(true);
    expect(isAllowed(rules, "other", "/star")).toBe(false);
  });

  it("always allows /robots.txt, and follows availability", () => {
    const disallowAll = parseRobots("User-agent: *\nDisallow: /");
    expect(isAllowed(disallowAll, "bot", "/robots.txt")).toBe(true);
    expect(isAllowed({ ...disallowAll, availability: "unavailable" }, "bot", "/x")).toBe(true);
    expect(isAllowed({ ...parseRobots(""), availability: "unreachable" }, "bot", "/x")).toBe(false);
  });
});

describe("delayFor", () => {
  it("answers the selected group's delay, as a value or as the text it was cached as", () => {
    const rules = parseRobots("User-agent: *\nCrawl-delay: 10\nUser-agent: foobot\nCrawl-delay: 0.5");
    expect(delayFor(rules, "foobot")).toMatchObject({ seconds: 0n, nanos: 500_000_000 });
    expect(delayFor(rules, "other")).toMatchObject({ seconds: 10n, nanos: 0 });
    const cached = { ...rules, groups: [{ ...rules.groups[0], crawlDelay: "10s" }] };
    expect(delayFor(cached, "other")).toEqual(celDurationFromNanos(10_000_000_000n));
    expect(delayFor(parseRobots("User-agent: *\nDisallow: /"), "bot")).toBeNull();
    expect(delayFor({ ...rules, availability: "unavailable" }, "foobot")).toBeNull();
  });
});
