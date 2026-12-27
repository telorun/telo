import { analyzeLoadedGraph, Loader, type ManifestSource } from "@telorun/analyzer";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const PLACEMENTS = new URL("../../tests/__fixtures__/manifest-migrations/ui-data-replaced/placements/", import.meta.url);

const files: ManifestSource = {
  supports: (url) => url.startsWith("file://"),
  async read(url) {
    const path = fileURLToPath(url);
    const file = existsSync(path) && statSync(path).isDirectory() ? join(path, "telo.yaml") : path;
    return { text: readFileSync(file, "utf8"), source: pathToFileURL(file).href };
  },
  resolveRelative: (base, relative) => pathToFileURL(resolve(dirname(fileURLToPath(base)), relative)).href,
};

/** A manifest's documents, a tagged value as its tag and source: as written, or once its imports' migrations have run. */
async function documents(file: string, migrated: boolean): Promise<unknown> {
  const graph = await new Loader([files]).loadGraph(new URL(file, PLACEMENTS).href, { desugarImports: true, migrate: true });
  // The migrations run where the graph's kinds are registered.
  if (migrated) await analyzeLoadedGraph(graph);
  return JSON.parse(
    JSON.stringify(graph.entry.owner.manifests, (_key, value) => (value?.__tagged === true ? { [`!${value.engine}`]: value.source } : value)),
  );
}

describe("a manifest written with `Ui.Data`", () => {
  // It analyses the whole of `ui`.
  it("is loaded as a query view where a node placed one inline, under the node's keys, and as a view of any other", { timeout: 60_000 }, async () => {
    expect(await documents("legacy.yaml", true)).toEqual(await documents("current.yaml", false));
  });
});
