import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readXPath, readXsltPattern, undeclaredPrefixes } from "../src/xpath-reading.js";

interface Row {
  readonly id: string;
  readonly format: "xpath" | "xslt-pattern";
  readonly selector: string;
  readonly declared?: readonly string[];
  readonly expect: unknown;
}

const here = dirname(fileURLToPath(import.meta.url));
const { rows } = JSON.parse(readFileSync(resolve(here, "../../xpath-conformance/vectors.json"), "utf8")) as {
  rows: Row[];
};

describe("XPath conformance vectors", () => {
  for (const row of rows) {
    it(row.id, () => {
      const reading = row.format === "xpath" ? readXPath(row.selector) : readXsltPattern(row.selector);
      const answer =
        "invalid" in reading
          ? { invalid: { reason: reading.invalid, offset: reading.offset } }
          : { prefixes: reading.prefixes, undeclared: undeclaredPrefixes(reading.prefixes, new Set(row.declared ?? [])) };
      expect(answer).toEqual(row.expect);
    });
  }
});
