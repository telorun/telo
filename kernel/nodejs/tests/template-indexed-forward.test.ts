import * as path from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A template body's repeat may read its source past references, and a bare
 * forward may index a map by a binding's key or a list by its index: each
 * member is handed its element's own configuration, and nothing where the
 * entry is absent.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, "__fixtures__/template-forward/indexed/telo.yaml");

describe("an indexed template forward", () => {
  it("hands each member what its key or index reaches, references crossed, and nothing where it is absent", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    await kernel.load(fixture);
    await kernel.boot();
    try {
      const result = (await kernel.invoke("Lib.Admin.admin", {})) as {
        formResults: Record<string, { result: unknown }>;
        captionResults: { entries: ReadonlyMap<unknown, { key: unknown; value: { result: unknown } }> };
      };
      // `load` is labelled, `space` is not: its form receives no fields.
      expect(result.formResults).toEqual({
        load: { result: { label: "CPU", fields: ["user", "system"] } },
        space: { result: { label: "Disk", fields: [] } },
      });
      // Two titles for three names: the third caption receives no text.
      expect([...result.captionResults.entries.values()].map((e) => [e.key, e.value.result])).toEqual([
        [0n, "One"],
        [1n, "Two"],
        [2n, "untitled"],
      ]);
    } finally {
      await kernel.teardown();
    }
  });
});
