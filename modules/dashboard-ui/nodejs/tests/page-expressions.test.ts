import { describe, expect, it } from "vitest";
import { pageExpressions } from "../src/page-expressions.js";

const page = (expression: string, repeat?: Record<string, unknown>) => pageExpressions({ expression }, { repeat });

describe("an expression of a dashboard on a page", () => {
  it("reads every parameter from the nearest answer, and names the place where it is nothing else", () => {
    expect(page("parameters.threshold")).toEqual({ expression: "data.parameters.threshold", chain: { root: "data", path: ["parameters", "threshold"] } });
    expect(page("has(parameters.a) ? parameters['b'] : row.c")).toEqual({ expression: "has(data.parameters.a) ? data.parameters['b'] : row.c" });
  });

  it("leaves a name the expression binds itself alone", () => {
    expect(page("[1].map(parameters, parameters + 1)")).toEqual({ expression: "[1].map(parameters, parameters + 1)" });
    expect(page("[1].map(data, data + parameters.a)")).toEqual({ expression: "[1].map(data, data + .data.parameters.a)" });
  });

  it("holds the parameters of a preview, which has no answer to read them from", () => {
    expect(pageExpressions({ expression: "row.depth > parameters.threshold" }, { parameters: { threshold: 30n } })).toEqual({ expression: "row.depth > 30" });
  });

  it("holds the value it is repeated for, and leaves fixed values and settings as they are", () => {
    expect(pageExpressions({ y: { expression: "repeat.queue + row.x" }, props: { expression: "repeat.queue" }, at: { value: "repeat.queue" }, columns: [{ value: { expression: "repeat.queue" } }] }, { repeat: { queue: "a'b" } })).toEqual({
      y: { expression: `"a'b" + row.x` },
      props: { expression: "repeat.queue" },
      at: { value: "repeat.queue" },
      columns: [{ value: { expression: `"a'b"` } }],
    });
  });
});
