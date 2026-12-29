import { celUint } from "@telorun/cel";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileNumberFormat, type NumberFormat, type NumberFormatValue } from "../src/index.js";

type TypedValue = { int: string } | { uint: string } | { double: string } | null;

const vectors = JSON.parse(
  readFileSync(new URL("../../conformance/number-format.json", import.meta.url), "utf8"),
) as {
  rows: { id: string; format: NumberFormat; lang: string; value: TypedValue; text: string }[];
  refused: { id: string; format: NumberFormat }[];
};

function hostValue(value: TypedValue): NumberFormatValue {
  if (value === null) return null;
  if ("double" in value) return Number(value.double);
  return "int" in value ? BigInt(value.int) : celUint(BigInt(value.uint));
}

describe("the number format vectors", () => {
  it("are written as recorded", () => {
    const written = vectors.rows.map((row) => [row.id, compileNumberFormat(row.format, row.lang)(hostValue(row.value))]);
    expect(written).toEqual(vectors.rows.map((row) => [row.id, row.text]));
    // A row that goes missing is seen by the count alone.
    expect([vectors.rows.length, vectors.refused.length]).toEqual([87, 3]);
  });

  it.each(vectors.refused)("refuse the format of $id", ({ format }) => {
    expect(() => compileNumberFormat(format, "en")).toThrow(RangeError);
  });
});

describe("the number data", () => {
  it("is what the pinned CLDR packages generate, and the shape lists today's currencies", () => {
    const script = fileURLToPath(new URL("../scripts/generate-number-data.mjs", import.meta.url));
    execFileSync(process.execPath, [script, "--check"], { stdio: "pipe" });
  });
});
