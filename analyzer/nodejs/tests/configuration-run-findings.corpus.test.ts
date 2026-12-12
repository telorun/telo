import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeRunFindings } from "../src/cel-site-judgements.js";
import { generatedCorpus, loadGenerated } from "./configuration-cost-fixtures.js";
import { fileCorpus, loadFile, ROOT } from "./configuration-corpus.js";

/** What every configuration run and every run of a branch no configuration
 *  takes contributes toward the output, across the corpus and the generated
 *  corpus: each as `<file> <purpose> <what>`. */
async function runContributions(): Promise<string[]> {
  const found: string[] = [];
  let reading = "";
  const stop = observeRunFindings((purpose, contribution) => {
    if (purpose !== "configuration" && purpose !== "unreachable") return;
    const at = `${reading} ${purpose}`;
    for (const d of contribution.diagnostics) found.push(`${at} diagnostic ${String(d.code)}`);
    if (contribution.ruleVerdicts) found.push(`${at} rule verdicts`);
    for (const d of contribution.dependencyDefinitionFindings) found.push(`${at} dependency definition ${String(d.code)}`);
  });
  try {
    for (const file of fileCorpus()) {
      reading = file;
      const loaded = await loadFile(join(ROOT, file));
      new StaticAnalyzer().analyze(loaded.manifests, {
        moduleDocuments: loaded.moduleDocuments,
        positions: loaded.positions,
        applicationSources: loaded.applicationSources,
      });
    }
    for (const [name, text] of generatedCorpus()) {
      reading = `generated ${name}`;
      const loaded = await loadGenerated(name, text);
      new StaticAnalyzer().analyze(loaded.manifests, {
        moduleDocuments: loaded.moduleDocuments,
        positions: loaded.positions,
        applicationSources: loaded.applicationSources,
      });
    }
  } finally {
    stop();
  }
  return [...new Set(found)].sort();
}

describe("the runs over configurations", () => {
  it("contribute no finding, rule verdict or dependency-definition finding in any configuration run or run of a branch no configuration takes", async () => {
    expect(await runContributions()).toEqual([]);
  }, 600_000);
});
