import { celTimestamp, isCompiledValue } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { buildCelEnvironment } from "../src/cel/environment.js";
import { compileExpression } from "../src/cel/compile.js";
import { EVALUATION_NOW_KEY } from "../src/cel/module-call.js";

const env = buildCelEnvironment();

describe("compileExpression", () => {
  it("returns a CompiledValue that evaluates against a runtime context", () => {
    const cv = compileExpression("variables.port", env);
    expect(isCompiledValue(cv)).toBe(true);
    expect(cv.call({ variables: { port: 8080 } })).toBe(8080);
  });

  it("captures the source text on the CompiledValue", () => {
    const cv = compileExpression("a + b", env);
    expect(cv.source).toBe("a + b");
  });

  it("throws on syntax errors", () => {
    expect(() => compileExpression("variables.", env)).toThrow();
  });

  it("hands each evaluation the instant bound on its own activation", () => {
    // One compiled value, two hosts at different instants: each reads its own.
    const cv = compileExpression("nowIso()", env);
    const first = celTimestamp(1772355600n, 0);
    const second = celTimestamp(1900000000n, 0);
    expect(cv.call({ [EVALUATION_NOW_KEY]: first })).toBe("2026-03-01T09:00:00.000Z");
    expect(cv.call({ [EVALUATION_NOW_KEY]: second })).toBe("2030-03-17T17:46:40.000Z");
  });
});
