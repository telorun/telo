import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileDateTimeFormat, type DateTimeFields } from "../src/index.js";

interface Call {
  id: string;
  fields: DateTimeFields;
  lang: string;
  zone: string;
}

const vectors = JSON.parse(
  readFileSync(new URL("../../conformance/date-time-format.json", import.meta.url), "utf8"),
) as {
  rows: (Call & { instant: number | null; text: string })[];
  refused: Call[];
  refusedInstants: { id: string; zone: string; instant: number | string }[];
};

describe("the date and time vectors", () => {
  it("are written as recorded", () => {
    const written = vectors.rows.map((row) => [
      row.id,
      compileDateTimeFormat(row.fields, row.lang, row.zone)(row.instant),
    ]);
    expect(written).toEqual(vectors.rows.map((row) => [row.id, row.text]));
    // A row that goes missing is seen by the count alone.
    expect([vectors.rows.length, vectors.refused.length, vectors.refusedInstants.length]).toEqual([81, 4, 7]);
  });

  it("writes nothing for an undefined instant", () => {
    expect(compileDateTimeFormat("date", "en", "UTC")(undefined)).toBe("");
  });

  it.each(vectors.refused)("refuse to compile: $id", ({ fields, lang, zone }) => {
    expect(() => compileDateTimeFormat(fields, lang, zone)).toThrow(RangeError);
  });

  it.each(vectors.refusedInstants)("refuse to write: $id", ({ instant, zone }) => {
    const write = compileDateTimeFormat("dateTime", "en", zone);
    expect(() => write(Number(instant))).toThrow(RangeError);
  });
});

describe("the date and time data", () => {
  it("is what the pinned CLDR packages generate", () => {
    const script = fileURLToPath(new URL("../scripts/generate-date-time-data.mjs", import.meta.url));
    execFileSync(process.execPath, [script, "--check"], { stdio: "pipe" });
  });
});
