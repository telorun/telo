import { describe, expect, it } from "vitest";
import { errorTypeOf, InvokeError, RuntimeError } from "../src/index.js";

const wrap = (cause?: unknown): RuntimeError =>
  Object.assign(new RuntimeError("ERR_EXECUTION_FAILED", "failed"), cause === undefined ? {} : { cause });

describe("errorTypeOf", () => {
  it.each([
    ["a wrap over an uncoded error: its class", wrap(wrap(new TypeError("boom"))), "TypeError"],
    ["a wrap over a coded error: its code", wrap(Object.assign(new Error("reset"), { code: "ECONNRESET" })), "ECONNRESET"],
    ["a wrap over a thrown string", wrap("boom"), "UnknownError"],
    ["a wrap with no cause: the wrap's code", wrap(), "ERR_EXECUTION_FAILED"],
    [
      "any other code: never read through",
      Object.assign(new Error("failed", { cause: new TypeError("boom") }), { code: "ERR_FUNCTION_FAILED" }),
      "ERR_FUNCTION_FAILED",
    ],
    [
      "a refusal a controller coded so itself",
      new InvokeError("ERR_EXECUTION_FAILED", "failed", undefined, { cause: new TypeError("boom") }),
      "ERR_EXECUTION_FAILED",
    ],
  ])("reads %s", (_label, thrown, type) => {
    expect(errorTypeOf(thrown)).toBe(type);
  });

  it("ends on a wrap that causes itself", () => {
    const outer = wrap();
    Object.assign(outer, { cause: wrap(outer) });
    expect(errorTypeOf(outer)).toBe("ERR_EXECUTION_FAILED");
  });
});
