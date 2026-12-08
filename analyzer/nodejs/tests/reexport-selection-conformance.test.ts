import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Loader } from "../src/manifest-loader.js";
import { libraryReexports } from "../src/reexport-selection.js";
import type { ManifestSource } from "../src/types.js";

/** `analyzer/reexport-selection-conformance/`: each vector is a library marking
 *  imports `reexport: true` and what those imports bring into its exports. */
const VECTORS = fileURLToPath(new URL("../../reexport-selection-conformance/vectors/", import.meta.url));

/** Every YAML file of a vector, keyed by its path under `/vector`. */
function filesUnder(root: string, dir = root, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) filesUnder(root, path, out);
    else if (name.endsWith(".yaml")) out[`/vector${path.slice(root.length).replace(/\\/g, "/")}`] = readFileSync(path, "utf8");
  }
  return out;
}

/** The vector's files, a directory resolving to its `telo.yaml`. */
function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => {
      const resolved = new URL(relative, `file://${base}`).pathname;
      return resolved.endsWith(".yaml") ? resolved : `${resolved}/telo.yaml`;
    },
  };
}

describe("re-export selection conformance", () => {
  for (const vector of readdirSync(VECTORS)) {
    it(vector, async () => {
      const dir = join(VECTORS, vector);
      const graph = await new Loader([inMemorySource(filesUnder(dir))]).loadGraph("/vector/telo.yaml", {
        desugarImports: true,
      });
      expect(graph.errors).toEqual([]);
      const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8"));
      expect(JSON.parse(JSON.stringify(libraryReexports(graph, graph.entry)))).toEqual(expected);
    });
  }
});
