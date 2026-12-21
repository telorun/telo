import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments, type ScalarTag } from "yaml";

// Every failure a crawl operation lets reach a caller is shown to a person, so
// each code a kind declares carries the message shown. `Visit` and `Visitor`
// fail into the frontier's retry and dead letter, never to a caller.

const manifest = fileURLToPath(new URL("../../telo.yaml", import.meta.url));
const tag = (name: string): ScalarTag => ({ tag: name, resolve: (value: string) => value });
const customTags = ["!cel", "!interpolate", "!ref", "!path", "!literal", "!sql"].map(tag);
const internal = new Set(["Visit", "Visitor"]);

describe("crawl's declared failures", () => {
  it("give every code a kind declares a display message", () => {
    const missing: string[] = [];
    for (const document of parseAllDocuments(readFileSync(manifest, "utf8"), { customTags })) {
      const doc = document.toJS() as { metadata?: { name?: string }; throws?: { codes?: Record<string, { displayMessage?: unknown }> } };
      const name = doc?.metadata?.name ?? "";
      if (internal.has(name)) continue;
      for (const [code, entry] of Object.entries(doc?.throws?.codes ?? {})) {
        if (entry?.displayMessage === undefined) missing.push(`${name} ${code}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
