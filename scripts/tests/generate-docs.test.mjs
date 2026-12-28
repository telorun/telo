// generate-docs: which committed pages `--check` reports.
// Run: node --test scripts/tests/*.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { stalePages } from "../generate-docs.mjs";

const root = mkdtempSync(join(tmpdir(), "generate-docs-"));
after(() => rmSync(root, { recursive: true, force: true }));

describe("generate-docs", () => {
  it("reports a page that differs from its rendering or is missing", () => {
    writeFileSync(join(root, "current.md"), "a\n");
    writeFileSync(join(root, "edited.md"), "a\nby hand\n");
    const pages = ["current.md", "edited.md", "missing.md"].map((file) => ({ file, text: "a\n" }));
    assert.deepEqual(stalePages(root, pages), ["edited.md", "missing.md"]);
  });
});
