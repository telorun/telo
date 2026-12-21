import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments, type ScalarTag } from "yaml";

// A flow mapping whose description swallowed the keys after it leaves the
// member untyped while every check still passes, so the manifest is read for
// description text ending in a schema keyword's `, key:`.

const manifest = fileURLToPath(new URL("../../telo.yaml", import.meta.url));
const tag = (name: string): ScalarTag => ({ tag: name, resolve: (value: string) => value });
const customTags = ["!cel", "!interpolate", "!ref", "!path", "!literal", "!sql"].map(tag);
const swallowed =
  /,\s*\\?"?(\$ref|type|minimum|maximum|exclusiveMinimum|exclusiveMaximum|items|format|default|enum|const|title|pattern|minLength|maxLength|minItems|maxItems|properties|required|additionalProperties|anyOf|x-telo-[\w-]+)\s*:/;

function swallowedAt(node: unknown, pointer: string, found: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => swallowedAt(item, `${pointer}/${index}`, found));
    return;
  }
  if (node === null || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node)) {
    if (key === "description" && typeof value === "string" && swallowed.test(value)) found.push(`${pointer}/description`);
    else swallowedAt(value, `${pointer}/${key}`, found);
  }
}

describe("crawl's schema descriptions", () => {
  it("hold no schema keyword a flow mapping folded into the text", () => {
    const found: string[] = [];
    for (const document of parseAllDocuments(readFileSync(manifest, "utf8"), { customTags })) {
      const doc = document.toJS() as { metadata?: { name?: string } };
      swallowedAt(doc, doc?.metadata?.name ?? "", found);
    }
    expect(found).toEqual([]);
  });
});
