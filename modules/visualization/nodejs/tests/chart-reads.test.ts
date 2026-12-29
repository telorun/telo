import { describe, expect, it } from "vitest";
import { membersRead } from "../src/chart-reads.js";

const reads = (...expressions: string[]) => membersRead({ marks: [{ kind: "Visualization.RuleMark", y: { value: 1 }, label: { text: "t", values: expressions.map((expression) => ({ expression })) } }] }, "data");

describe("membersRead", () => {
  it("names each member read, however deep the expression stands", () => {
    expect(reads("data.from", "data.target / 2 + row.load", "has(data.to) ? data['other'].a : null")).toEqual(new Set(["from", "target", "to", "other"]));
  });

  it("is empty where the root is not read, a variable of that name included", () => {
    expect(reads("row.data", "[1].map(data, data + 1)")).toEqual(new Set());
  });

  it("is null where the root is read as a whole", () => {
    expect(reads("data.from", "size(data)")).toBeNull();
  });

  it("leaves a drawing function's settings alone", () => {
    expect(membersRead({ props: { rule: { expression: "data.from" } } }, "data")).toEqual(new Set());
  });
});
