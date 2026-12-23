import { RuntimeError, type RuntimeDiagnostic } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { runtimeFailureOf } from "../src/child-runtime.js";

describe("runtimeFailureOf", () => {
  const refused = (diagnostic: RuntimeDiagnostic) => new RuntimeError("ERR_REFUSED", "refused", [diagnostic]);

  it("names the holder of a refused reconcile's failure that has no place in a file", () => {
    const failure = runtimeFailureOf(
      refused({ severity: "error", kind: "Acme.Instance", resource: "inner", message: "Manifest validation failed" }),
      undefined,
      undefined,
      true,
    );

    expect(failure.diagnostics).toEqual([{ message: "Acme.Instance/inner: Manifest validation failed" }]);
  });

  it("leaves a static failure's message as the analyzer wrote it", () => {
    const failure = runtimeFailureOf(
      refused({
        severity: "error",
        kind: "Acme.Value",
        resource: "greet",
        message: "Acme.Value/greet: / is missing required property 'value'",
        origin: { filePath: "file:///app/telo.yaml", path: "kind" },
      }),
      undefined,
      undefined,
      true,
    );

    expect(failure.diagnostics).toEqual([{ message: "Acme.Value/greet: / is missing required property 'value'" }]);
  });
});
