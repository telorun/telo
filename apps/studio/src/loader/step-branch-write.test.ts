import { describe, expect, it } from "vitest";
import { withWrittenBranch } from "./step-branch-write";

describe("writing a branch a step never had", () => {
  const fields = { steps: [{ name: "a" }, { name: "b", if: "x", then: [], else: [{ name: "c" }] }] };

  it("adds an empty sequence at an unwritten key, leaving the rest as it was", () => {
    const next = withWrittenBranch(fields, "/steps/0/else");
    expect(next).toEqual({ steps: [{ name: "a", else: [] }, fields.steps[1]] });
    expect((next.steps as unknown[])[1]).toBe(fields.steps[1]);
  });

  it("returns the same fields when the branch is written", () => {
    expect(withWrittenBranch(fields, "/steps/1/else")).toBe(fields);
  });
});
