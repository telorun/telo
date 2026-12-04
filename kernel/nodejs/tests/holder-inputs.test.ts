import { ERR_INPUT_INVALID, InvokeError } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { withHolderInputs } from "../src/holder-inputs.js";

describe("withHolderInputs", () => {
  it("adds the holder's members to the author's inputs", () => {
    expect(withHolderInputs({ window: "5m" }, { at: "t" }, "Acme.Series", "requests")).toEqual({ window: "5m", at: "t" });
    expect(withHolderInputs(undefined, { at: "t" }, "Acme.Series", "requests")).toEqual({ at: "t" });
  });

  it("refuses a member both write, naming it in the issues", () => {
    let caught: unknown;
    try {
      withHolderInputs({ at: "a", "x/y": 1 }, { at: "b", "x/y": 2 }, "Acme.Series", "requests");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvokeError);
    expect((caught as InvokeError).code).toBe(ERR_INPUT_INVALID);
    expect((caught as InvokeError).message).toContain("'at', 'x/y' are passed by the slot's holder itself");
    expect((caught as InvokeError).data).toEqual({
      issues: [
        { pointer: "/at", keyword: "invalid", params: {} },
        { pointer: "/x~1y", keyword: "invalid", params: {} },
      ],
    });
  });
});
