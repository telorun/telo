import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { enablementRules } from "../src/enablement.js";
import { evaluateDelegated, type Site } from "./delegated-reference.js";

const read = (name: string) => JSON.parse(readFileSync(new URL(`../../conformance/${name}`, import.meta.url), "utf8"));

interface OutcomeRow {
  name: string;
  site: Site;
  expression: string;
  roots: Record<string, unknown>;
  schemas?: Record<string, unknown>;
  outcome: string;
  value?: unknown;
  code?: string;
}

describe("delegated-outcomes.json", () => {
  it.each((read("delegated-outcomes.json").rows as OutcomeRow[]).map((row) => [row.name, row] as const))("%s", (_name, row) => {
    const answer = evaluateDelegated(row.expression, row.roots, row.schemas, row.site);
    expect(answer.outcome).toBe(row.outcome);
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
  outcome?: string;
}

describe("integer-binding.json", () => {
  it.each((read("integer-binding.json").rows as IntegerRow[]).map((row) => [row.name, row] as const))("%s", (_name, row) => {
    const answer = evaluateDelegated(row.expression, row.roots, row.schemas);
    if (row.outcome === "failure") expect(answer.outcome).toBe("failure");
    else expect(answer).toEqual({ outcome: "value", value: row.result });
  });
});

interface EnablementRow {
  name: string;
  rules?: { expression: string; message: string }[];
  roots?: Record<string, unknown>;
  schemas?: Record<string, unknown>;
  enabled?: boolean;
  message?: string;
  authored?: Parameters<typeof enablementRules>[0];
  wire?: unknown;
}

/** The first failing rule's message, or none when every rule holds. */
function decided(rules: { expression: string; message: string }[], roots: Record<string, unknown>, schemas?: Record<string, unknown>) {
  for (const rule of rules) {
    const answer = evaluateDelegated(rule.expression, roots, schemas, "boolean");
    if (!(answer.outcome === "value" && answer.value === true)) return { enabled: false, message: rule.message };
  }
  return { enabled: true };
}

describe("enablement.json", () => {
  it.each((read("enablement.json").rows as EnablementRow[]).map((row) => [row.name, row] as const))("%s", (_name, row) => {
    if (row.authored) {
      expect(enablementRules(row.authored)).toEqual(row.wire);
      return;
    }
    const answer = decided(row.rules!, row.roots ?? {}, row.schemas);
    expect(answer.enabled).toBe(row.enabled);
    if (row.message !== undefined) expect(answer.message).toBe(row.message);
  });
});
