import { describe, expect, it } from "vitest";
import { readDecisionExpression } from "../src/index.js";

describe("readDecisionExpression", () => {
  it("reads neither name a two-variable comprehension binds, and the input it ranges over", () => {
    expect(readDecisionExpression("variables.tags.exists(k, v, k == v && v == variables.wanted)").reads).toEqual([
      { class: "input", read: { input: "variables", name: "tags", projection: "whole", chain: "variables.tags" } },
      { class: "input", read: { input: "variables", name: "wanted", projection: "whole", chain: "variables.wanted" } },
    ]);
  });
});
