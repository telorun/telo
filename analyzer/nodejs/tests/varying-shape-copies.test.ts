import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SOURCES = new URL("../src/", import.meta.url);

/** Every source file, by its path under `src/`, with its text. */
function sources(): [string, string][] {
  const out: [string, string][] = [];
  for (const entry of readdirSync(SOURCES, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    const path = `${entry.parentPath ?? (entry as unknown as { path: string }).path}/${entry.name}`;
    out.push([path.slice(SOURCES.pathname.length).replace(/^\//, ""), readFileSync(path, "utf8")]);
  }
  return out;
}

// The corpus half — no read of a registered or announced copy of a varying
// shape across the corpus and the generated corpus — is the counter
// `configurations.corpus.test.ts` holds at zero.
describe("a named shape some configuration varies", () => {
  it("is held in a layer only where the named-shape reader decides what the layer keeps, and only the census's layer, the same at every opening, outlives one", () => {
    const opening: string[] = [];
    const layers: string[] = [];
    const kept: string[] = [];
    for (const [path, text] of sources()) {
      for (const match of text.matchAll(/\.openShapeLayer\(([^)]*)\)/g)) opening.push(`${path}: ${match[1]}`);
      for (const match of text.matchAll(/\bwithShapeLayer\(\s*([\w.]+),\s*([^,]+?),\s*\(\)/g)) layers.push(`${path}: ${match[2]}`);
      for (const match of text.matchAll(/\.withKeptShapeLayer\(\s*([\w.]+),\s*([^,]+?),/g)) kept.push(`${path}: ${match[1]}, ${match[2]}`);
    }
    // One door opens a layer: the analysis's own, the registry's delegation to
    // its store, and the store's own for a kept layer's first opening.
    expect(opening.sort()).toEqual(["analyzer.ts: shared", "definition-registry.ts: shared", "definition-schema-store.ts: shared"]);
    expect(layers.length).toBeGreaterThan(0);
    expect(layers.filter((layer) => !layer.endsWith("(id) => !setup.namedShapes.varies(id)"))).toEqual([]);
    // The one kept layer: the census's, every option of every varying shape,
    // and the registry's delegation to its store.
    expect(kept.sort()).toEqual(["analyzer.ts: setup, (id) => !setup.namedShapes.varies(id)", "definition-registry.ts: token, shared"]);
  });
});
