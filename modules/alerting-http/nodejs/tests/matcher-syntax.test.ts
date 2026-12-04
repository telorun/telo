import { describe, expect, it } from "vitest";
import { formatMatcher, fromWireMatcher, MatcherSyntaxError, parseMatchers, toWireMatcher } from "../src/matcher-syntax.js";

describe("Alertmanager matcher text", () => {
  it("reads quoted and bare values, every operator, and braces with several matchers", () => {
    expect(parseMatchers('alertname="Down"')).toEqual([{ label: "alertname", op: "=", value: "Down" }]);
    expect(parseMatchers('{team=checkout, severity=~"crit.*", env!="dev", job!~"a,b"}')).toEqual([
      { label: "team", op: "=", value: "checkout" },
      { label: "severity", op: "=~", value: "crit.*" },
      { label: "env", op: "!=", value: "dev" },
      { label: "job", op: "!~", value: "a,b" },
    ]);
    expect(parseMatchers("")).toEqual([]);
  });

  it("round-trips a value holding quotes and backslashes", () => {
    const matcher = { label: "path", op: "=~" as const, value: 'say "hi"\\d+' };
    expect(parseMatchers(formatMatcher(matcher))).toEqual([matcher]);
  });

  it("refuses text that is no matcher", () => {
    expect(() => parseMatchers("alertname")).toThrow(MatcherSyntaxError);
    expect(() => parseMatchers('alertname="Down')).toThrow(MatcherSyntaxError);
  });

  it("converts to and from the wire form, isEqual absent meaning equal", () => {
    expect(toWireMatcher({ label: "a", op: "!~", value: "x" })).toEqual({ name: "a", value: "x", isRegex: true, isEqual: false });
    expect(fromWireMatcher({ name: "a", value: "x", isRegex: false })).toEqual({ label: "a", op: "=", value: "x" });
    expect(fromWireMatcher({ name: "a", value: "x", isRegex: true, isEqual: false })).toEqual({ label: "a", op: "!~", value: "x" });
    expect(() => fromWireMatcher({ name: "a", value: "x" })).toThrow(MatcherSyntaxError);
  });
});
