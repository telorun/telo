import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { observeAnalysisReadings, StaticAnalyzer } from "../src/analyzer.js";
import { observeAnalysisRuns, type AnalysisRunPurpose } from "../src/cel-site-judgements.js";
import { generatedCorpus, loadGenerated } from "./configuration-cost-fixtures.js";
import { fileCorpus, loadFile, ROOT } from "./configuration-corpus.js";

/** Every analysis of a whole manifest set each analysis of the corpus and the
 *  generated corpus makes — every pass but a key's environment — as
 *  `<file> <purposes>` where it is not what its driver makes: none for an
 *  analysis over every configuration, one plain run for a set no choice or
 *  template construct varies. */
async function wholeSetRuns(): Promise<string[]> {
  const found: string[] = [];
  const check = async (reading: string, loaded: Awaited<ReturnType<typeof loadFile>>) => {
    const runs: AnalysisRunPurpose[] = [];
    let overEveryConfiguration = false;
    const stop = observeAnalysisRuns((purpose) => {
      if (purpose !== "door" && purpose !== "own") runs.push(purpose);
    });
    const stopReadings = observeAnalysisReadings(() => {
      overEveryConfiguration = true;
    });
    try {
      new StaticAnalyzer().analyze(loaded.manifests, {
        moduleDocuments: loaded.moduleDocuments,
        positions: loaded.positions,
        applicationSources: loaded.applicationSources,
      });
    } finally {
      stop();
      stopReadings();
    }
    const expected = overEveryConfiguration ? [] : ["whole"];
    if (runs.join(",") !== expected.join(",")) found.push(`${reading} ${overEveryConfiguration ? "union" : "plain"}: ${runs.join(",")}`);
  };
  for (const file of fileCorpus()) await check(file, await loadFile(join(ROOT, file)));
  for (const [name, text] of generatedCorpus()) await check(`generated ${name}`, await loadGenerated(name, text));
  return found;
}

describe("an analysis over every configuration", () => {
  it("analyses no configuration, no branch no configuration takes and no setup on its own: a plain run only for a set no choice varies", async () => {
    expect(await wholeSetRuns()).toEqual([]);
  }, 600_000);
});
