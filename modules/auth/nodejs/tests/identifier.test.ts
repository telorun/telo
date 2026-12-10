import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { normalizeIdentifier } from "../src/identifier.js";

const rows = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../tests/__fixtures__/identifier-rows.json", import.meta.url)), "utf8"),
) as Array<{ name: string; input: string; expected: string }>;

describe("normalizeIdentifier", () => {
  it.each(rows)("$name", ({ input, expected }) => {
    const form = normalizeIdentifier(input);
    expect(form).toBe(expected);
    expect(normalizeIdentifier(form)).toBe(form);
  });
});
