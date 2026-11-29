import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { evaluate } from "../src/browser/delegated.js";
import { failingRule } from "../src/browser/enablement.js";
import { expressionOf, rootsOf } from "./delegated-support.js";

const rowsOf = <T>(file: string): T[] => JSON.parse(readFileSync(new URL(`../../../ui/conformance/${file}`, import.meta.url), "utf8")).rows;

interface OutcomeRow {
  name: string;
  site: "any" | "boolean";
  expression: string;
  roots: Record<string, unknown>;
  schemas?: Record<string, unknown>;
  outcome: "value" | "nothing" | "failure";
  value?: unknown;
  code?: string;
}

describe("delegated-outcomes.json", () => {
  it.each(rowsOf<OutcomeRow>("delegated-outcomes.json").map((row) => [row.name, row] as const))("%s", (_name, row) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answer = evaluate(expressionOf(row.expression), rootsOf(row.roots, row.schemas), row.site);
    expect(answer.kind).toBe(row.outcome);
    if (row.outcome === "value") expect((answer as { value: unknown }).value).toEqual(row.value);
    if (row.code !== undefined) expect((answer as { code?: string }).code).toBe(row.code);
  });
});

interface IntegerRow {
  name: string;
  expression: string;
  roots: Record<string, unknown>;
  schemas: Record<string, unknown>;
  result?: unknown;
  outcome?: "failure";
}

describe("integer-binding.json", () => {
  it.each(rowsOf<IntegerRow>("integer-binding.json").map((row) => [row.name, row] as const))("%s", (_name, row) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answer = evaluate(expressionOf(row.expression), rootsOf(row.roots, row.schemas));
    if (row.outcome === "failure") expect(answer.kind).toBe("failure");
    else expect(answer).toEqual({ kind: "value", value: row.result });
  });
});

interface EnablementRow {
  name: string;
  rules?: { expression: string; message: string }[];
  roots?: Record<string, unknown>;
  schemas?: Record<string, unknown>;
  enabled?: boolean;
  message?: string;
}

describe("enablement.json", () => {
  // A row naming `authored` and `wire` pins `ui`'s normalization, which the renderer never sees.
  const rows = rowsOf<EnablementRow>("enablement.json").filter((row) => row.rules !== undefined);
  it.each(rows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rules = row.rules!.map((rule) => ({ condition: expressionOf(rule.expression), message: rule.message as never }));
    const failing = failingRule(rules, rootsOf(row.roots, row.schemas));
    expect(failing === undefined).toBe(row.enabled);
    if (row.message !== undefined) expect(failing?.message).toBe(row.message);
  });
});
