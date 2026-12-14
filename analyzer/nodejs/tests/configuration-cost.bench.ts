import { bench, describe } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { costApplication, loadGenerated, type CostHolding, type CostShape } from "./configuration-cost-fixtures.js";

/**
 * What a configuration costs the analysis: an application of 300 and of 3,000
 * resources analysed with no choice and at 1, 2, 4, 8 and 16 configurations,
 * read off enum variables. In `isolated` every tenth resource holds a choice
 * and the rest reach nothing that varies; in `reached` every resource reads
 * every dimension, as its declared type — but at two configurations, where the
 * expression is `variables.a` alone and its result carries the value, so each
 * of its checks is judged once per value. Each resource is a value, or a
 * resource calling one target through a reference slot (`reference`), or one
 * also rendering the target's failures in a catch list (`catching`).
 *
 * The rows: one configuration at most 1.5× no choice at both sizes, and its
 * per-resource time (t(3,000) − t(300)) / 2,700 at most 1.5× no choice's; each
 * doubling of the configurations adding at most 1.25× what the first doubling
 * added, or 2% of the one-configuration time, whichever is larger; and no choice
 * linear in the resources, at 3,000 at most 12.5× at 300. Each row is the
 * median of ten analyses.
 *
 * Run: `npx vitest bench --run tests/configuration-cost.bench.ts`;
 * `CONFIGURATION_COST_RESOURCES=300`, `CONFIGURATION_COST_COUNTS=0,1,2` and
 * `CONFIGURATION_COST_HOLDINGS=value` pick the rows.
 */

const RESOURCES = (process.env.CONFIGURATION_COST_RESOURCES ?? "300,3000").split(",").map(Number);
const COUNTS = (process.env.CONFIGURATION_COST_COUNTS ?? "0,1,2,4,8,16").split(",").map(Number) as (0 | 1 | 2 | 4 | 8 | 16)[];
const HOLDINGS = (process.env.CONFIGURATION_COST_HOLDINGS ?? "value,reference,catching").split(",") as CostHolding[];

const sets = async (shape: CostShape, resources: number, holding: CostHolding) =>
  Promise.all(
    COUNTS.map(
      async (n) =>
        [
          n,
          await loadGenerated(
            `configuration-cost-${shape}-${holding === "value" ? "" : `${holding}-`}${n}-${resources}.yaml`,
            costApplication(shape, n, resources, holding),
          ),
        ] as const,
    ),
  );

for (const resources of RESOURCES) {
  for (const shape of ["isolated", "reached"] as const) for (const holding of HOLDINGS) {
    const loaded = await sets(shape, resources, holding);
    describe(`${shape}, ${holding === "value" ? "" : `${holding}, `}${resources} resources`, () => {
      for (const [configurations, { manifests, moduleDocuments }] of loaded) {
        bench(
          configurations === 0 ? "no choice" : `${configurations} configuration${configurations > 1 ? "s" : ""}`,
          () => {
            new StaticAnalyzer().analyze(manifests, { moduleDocuments });
          },
          { iterations: 10, warmupIterations: 1 },
        );
      }
    });
  }
}
