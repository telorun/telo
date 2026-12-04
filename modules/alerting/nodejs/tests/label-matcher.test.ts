import { describe, expect, it } from "vitest";
import { labelsMatch, matcherMatches } from "../src/label-matcher.js";

describe("label matchers", () => {
  it("anchors a pattern at both ends", () => {
    expect(matcherMatches({ label: "s", op: "=~", value: "api" }, "api-2")).toBe(false);
    expect(matcherMatches({ label: "s", op: "=~", value: "api.*" }, "api-2")).toBe(true);
    expect(matcherMatches({ label: "s", op: "!~", value: "api" }, "api-2")).toBe(true);
  });

  it("reads an absent label as the empty string", () => {
    expect(labelsMatch([{ label: "team", op: "=", value: "" }], { service: "api" })).toBe(true);
    expect(labelsMatch([{ label: "team", op: "!=", value: "" }], { service: "api" })).toBe(false);
  });
});
