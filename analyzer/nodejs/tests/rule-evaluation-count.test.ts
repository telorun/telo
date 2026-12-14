import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeRuleEvaluations, type RuleFamily } from "../src/cel-site-judgements.js";
import { loadFile, ROOT } from "./configuration-corpus.js";
import { flagTargets, loadGenerated } from "./configuration-cost-fixtures.js";

/** Every rule family the analysis of `loaded` evaluates, in order. */
function evaluationsOf(loaded: Awaited<ReturnType<typeof loadFile>>): RuleFamily[] {
  const evaluations: RuleFamily[] = [];
  const stop = observeRuleEvaluations((family) => evaluations.push(family));
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
  } finally {
    stop();
  }
  return evaluations;
}

describe("rules over configurations", () => {
  const fixtures: Array<[RuleFamily, string]> = [
    ["resourceRules", "resource-rule-resolve-choice.yaml"],
    ["resourceRules", "resource-rule-function-choice.yaml"],
    ["resourceRules", "instances-rules.yaml"],
    ["referrerRules", "referrer-rule-resolve-choice.yaml"],
    ["referrerRules", "referrer-rule-peers-choice.yaml"],
    ["referrerRules", "referrer-rule-self-choice.yaml"],
    ["referrerRules", "referrer-rule-co-referrers-choice.yaml"],
  ];
  for (const [family, fixture] of fixtures) {
    it(`are evaluated at their relation sites: ${family}, ${fixture}`, async () => {
      const evaluations = evaluationsOf(await loadFile(join(ROOT, "tests/__fixtures__/configurations", fixture)));
      const judged = evaluations.filter((each) => each === family);
      expect(judged.length).toBeGreaterThan(0);
    }, 120_000);
  }
});
