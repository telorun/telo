import { readFileSync } from "node:fs";
import { documentTagFindings } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { parseManifestDocuments } from "../src/yaml-ast.js";
import { fileValueOf } from "../src/yaml-document-value.js";

// `templating/tag-conformance/sentinels.json`, which the Rust loader runs too. The
// tree is the loader's conversion, which the package exports only inside a whole
// parse that would also judge each row as a manifest, so it is called directly.
const rows = JSON.parse(
  readFileSync(new URL("../../../templating/tag-conformance/sentinels.json", import.meta.url), "utf8"),
) as { name: string; yaml: string; json?: unknown; refusal?: { code: string } }[];

describe("sentinels.json", () => {
  for (const row of rows) {
    it(row.name, () => {
      const [document] = parseManifestDocuments(row.yaml);
      const misuse = documentTagFindings(document!).expansion.map((m) => m.code);
      if (row.refusal) {
        expect(misuse).toEqual([row.refusal.code]);
        return;
      }
      expect(misuse).toEqual([]);
      // Compared as text, so key order is part of the answer.
      expect(JSON.stringify((fileValueOf(document!) as { value: unknown }).value)).toBe(JSON.stringify(row.json));
    });
  }
});
