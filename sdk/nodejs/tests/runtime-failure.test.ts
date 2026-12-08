import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatRuntimeFailure, runtimeFailureCause } from "../src/runtime-failure.js";

const messageVectors = JSON.parse(
  readFileSync(new URL("../../controller-protocol/vectors/messages.json", import.meta.url), "utf8"),
);

describe("formatRuntimeFailure", () => {
  const rendered = messageVectors.valid.filter(
    (row: any) => row.message === "Runtime.Exited" && row.body.failure,
  );

  it("has Runtime.Exited vectors carrying a failure", () => {
    expect(rendered.length).toBeGreaterThan(0);
  });

  it.each(rendered)("writes the stderr text the Runtime.Exited vector fixes for $body.run", (row: any) => {
    const display = (source: string): string => {
      const shown = row.rendered.display[source];
      if (shown === undefined) throw new Error(`the vector displays no source ${source}`);
      return shown;
    };
    expect(formatRuntimeFailure(row.body.failure, display)).toBe(row.rendered.text);
  });
});

describe("runtimeFailureCause", () => {
  it("leaves the bracket out of a failure with no code", () => {
    expect(runtimeFailureCause({ message: "exited with code 3" })).toBe("exited with code 3");
  });

  it("is the first leaf, followed down the first diagnostic", () => {
    expect(
      runtimeFailureCause({
        code: "ERR_RESOURCE_INITIALIZATION_FAILED",
        message: "1 resource failed to initialize",
        diagnostics: [
          {
            code: "ERR_RESOURCE_INITIALIZATION_FAILED",
            message: "1 resource failed to initialize",
            diagnostics: [{ code: "ERR_EXECUTION_FAILED", message: "connect ECONNREFUSED" }],
          },
        ],
      }),
    ).toBe("[ERR_EXECUTION_FAILED] connect ECONNREFUSED");
  });

  it("counts every further leaf, at any depth", () => {
    expect(
      runtimeFailureCause({
        code: "ERR_MANIFEST_VALIDATION_FAILED",
        message: "Manifest validation failed",
        diagnostics: [
          { code: "UNRESOLVED_REFERENCE", message: "!ref paymentStub names no resource in scope" },
          {
            code: "ERR_MANIFEST_VALIDATION_FAILED",
            message: "2 manifest errors",
            diagnostics: [
              { code: "SCHEMA_VIOLATION", message: "createInvoice.inputs: must have required property 'currency'" },
              { code: "SCHEMA_VIOLATION", message: "createInvoice.inputs: must have required property 'amount'" },
            ],
          },
        ],
      }),
    ).toBe("[UNRESOLVED_REFERENCE] !ref paymentStub names no resource in scope (+2 more)");
  });

  it("writes only the first line of a multi-line message", () => {
    expect(
      runtimeFailureCause({ code: "ERR_ASSERTION_FAILED", message: "expected 200, got 409\n  - 200\n  + 409" }),
    ).toBe("[ERR_ASSERTION_FAILED] expected 200, got 409");
  });
});
