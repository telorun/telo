import { celDurationFromNanos, toPlainJson } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { parsePromql, printPromql } from "../src/expression-text.js";
import { readExpression } from "../src/query-engine.js";

const seconds = (n: number) => celDurationFromNanos(BigInt(n) * 1_000_000_000n);

describe("a Metrics.Expression value", () => {
  it("holds every duration PromQL text spells as a duration value, and prints back to the text", () => {
    const text = "rate(x[5m] offset -1h) + max_over_time(y[10m:30s] offset 2m)";
    const value = parsePromql(text);
    expect(toPlainJson(value)).toEqual({
      binary: "+",
      left: { call: "rate", args: [{ range: "300s", selector: { metric: "x", offset: "-3600s" } }] },
      right: { call: "max_over_time", args: [{ subquery: { metric: "y" }, range: "600s", step: "30s", offset: "120s" }] },
    });
    expect((value as { left: { args: [{ range: unknown }] } }).left.args[0].range).toEqual(seconds(300));
    expect(printPromql(value)).toBe(text);
  });

  it("is refused where a duration is anything but a duration value, naming the node", () => {
    for (const range of [300_000, "300s"]) {
      expect(() => readExpression({ call: "rate", args: [{ range, selector: { metric: "x" } }] })).toThrow(
        expect.objectContaining({ code: "ERR_METRICS_EXPRESSION_INVALID", message: "expr.args[0].range is not a duration value" }),
      );
    }
  });
});
