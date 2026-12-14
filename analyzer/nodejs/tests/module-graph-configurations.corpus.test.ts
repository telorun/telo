import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Dimension } from "../src/configuration-dimensions.js";
import { fileCorpus, loadFile, ROOT } from "./configuration-corpus.js";
import { enumerateConfigurations } from "./configuration-enumeration.js";
import { drawingsOf, drawn } from "./module-graph-oracle.js";

/**
 * The module graph a host draws in one configuration, held to an oracle no
 * shared reading can bend: the same configuration's expansion analysed alone,
 * as a set no choice varies, on a registry of its own. Every corpus manifest
 * writing a choice, in each configuration its picker lists.
 */
describe("the module graph in every configuration", () => {
  it("draws each corpus manifest's edges and ports as that configuration's expansion analysed alone", async () => {
    const differing: string[] = [];
    for (const file of fileCorpus()) {
      const drawings = drawingsOf(await loadFile(join(ROOT, file)));
      if (drawings.dimensions.length === 0) continue;
      for (const configuration of enumerateConfigurations(drawings.dimensions as unknown as Dimension[])) {
        const { configured, oracle } = drawings.at(configuration);
        if (JSON.stringify(drawn(configured)) !== JSON.stringify(drawn(oracle))) {
          differing.push(`${file} ${JSON.stringify(configuration)}`);
        }
      }
    }
    expect(differing).toEqual([]);
  }, 580_000);
});
