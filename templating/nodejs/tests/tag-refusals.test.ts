import { describe, expect, it } from "vitest";
import { defaultRegistry } from "../src/builtins.js";
import { literalEngine } from "../src/engines/literal.js";
import { teloTags } from "../src/tag-refusals.js";

describe("teloTags", () => {
  it("lists a tag an engine registered later owns", () => {
    expect(teloTags()).not.toContain("!acme-text");
    defaultRegistry().register({ ...literalEngine, name: "acme-text" });
    expect(teloTags()).toContain("!acme-text");
  });
});
