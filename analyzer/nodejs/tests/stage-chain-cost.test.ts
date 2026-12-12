import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import {
  observeAnalysisRuns,
  observeAnalysisStages,
  observeCelSiteJudgements,
  observeConditionedPasses,
  observeDocumentStages,
  observeIdentifierPasses,
  observeKeyCosts,
  observeOwnStages,
  observePassBranches,
  observeRelationStages,
  observeRuleEvaluations,
  type AnalysisStage,
} from "../src/cel-site-judgements.js";
import { observeCallableDerivations, observeFunctionIndexes } from "../src/module-function-index.js";
import { observeShapePreparations } from "../src/definition-schema-store.js";
import { observeShapeVerdicts } from "../src/named-shape-reader.js";
import { loadGenerated, nestedSignatureChain, shapeChain } from "./configuration-cost-fixtures.js";

/**
 * The stage table: every stage of the analysis over all configurations, on
 * C(k) — k varying named shapes chained through each other — and on the chain
 * of k nested function-signature shapes, at k = 1/4/8/16. Each case is
 * measured from the start of the analysis to the end of its first configuration
 * or dead-branch run, which it stops at.
 *
 * A stage's counters are every judgement the analysis reports while it runs
 * and no stage nested in it does: a key's door, a normalization, a sub-verdict,
 * a document, own-check or relation stage, a conditioned pass, a rule family.
 * Its nodes are the size of its work: the nodes each key's environment holds
 * beside the shared layer, and those of each region normalized on its own.
 * Each stage holds t(2k)/t(k) ≤ 2.5 from 4 to 8 and from 8 to 16 on its
 * counters and on its nodes, both deterministic. Its wall-clock time is
 * printed, never asserted. The configuration list, the condition over it and
 * the configuration and dead-branch runs are printed with their times and held
 * to no bound: they are the per-configuration loop's.
 */

const KS = [1, 4, 8, 16] as const;
const RATIO = 2.5;

/** The stages that list or run the configurations, which no bound holds. */
const PER_CONFIGURATION: ReadonlySet<AnalysisStage> = new Set([
  "configurationList",
  "configurationCondition",
  "configurationRuns",
  "deadBranchRuns",
]);
const OUTSIDE = "(outside every stage)";

interface StageMeasure {
  /** Time inside the stage, nested stages included. */
  inclusive: number;
  /** Time inside the stage and no stage nested in it. */
  exclusive: number;
  entries: number;
  counters: Map<string, number>;
  /** The nodes its keys' environments hold and its regions normalized. */
  nodes: number;
}

interface Measured {
  readonly stages: ReadonlyMap<string, StageMeasure>;
  readonly milliseconds: number;
}

class Reached extends Error {}

const events = (m: StageMeasure): number => [...m.counters.values()].reduce((sum, n) => sum + n, 0);
const EMPTY: StageMeasure = { inclusive: 0, exclusive: 0, entries: 0, counters: new Map(), nodes: 0 };

async function measure(k: number, fixture: { readonly name: string; readonly text: string }): Promise<Measured> {
  const loaded = await loadGenerated(fixture.name, fixture.text);
  const stages = new Map<string, StageMeasure>();
  const measureOf = (name: string): StageMeasure => {
    let found = stages.get(name);
    if (!found) stages.set(name, (found = { inclusive: 0, exclusive: 0, entries: 0, counters: new Map(), nodes: 0 }));
    return found;
  };
  const open: { name: string; started: number; nested: number }[] = [];
  const count = (label: string, by = 1): void => {
    const counters = measureOf(open.at(-1)?.name ?? OUTSIDE).counters;
    counters.set(label, (counters.get(label) ?? 0) + by);
  };
  const stops = [
    observeAnalysisStages((stage, phase) => {
      const now = performance.now();
      if (phase === "start") {
        measureOf(stage).entries++;
        open.push({ name: stage, started: now, nested: 0 });
        return;
      }
      const closed = open.pop();
      if (closed?.name !== stage) throw new Error(`stage ${stage} ended inside ${closed?.name}`);
      const elapsed = now - closed.started;
      const measured = measureOf(stage);
      measured.inclusive += elapsed;
      measured.exclusive += elapsed - closed.nested;
      const parent = open.at(-1);
      if (parent) parent.nested += elapsed;
    }),
    observeKeyCosts((cost) => {
      if (cost.kind === "run") {
        if (cost.purpose === "configuration" || cost.purpose === "unreachable") throw new Reached(`first ${cost.purpose} run done`);
        return;
      }
      count(cost.kind === "door" ? `door:${cost.family}` : cost.kind);
      if (cost.kind === "door-nodes" || cost.kind === "region") measureOf(open.at(-1)?.name ?? OUTSIDE).nodes += cost.nodes;
    }),
    observeAnalysisRuns((purpose) => count(`run:${purpose}`)),
    observeCelSiteJudgements(() => count("cel-site")),
    observeConditionedPasses((pass) => count(`pass:${pass}`)),
    observePassBranches((pass) => count(`pass-branch:${pass}`)),
    observeDocumentStages((stage) => count(`document:${stage}`)),
    observeOwnStages((stage) => count(`own:${stage}`)),
    observeRelationStages((stage) => count(`relation:${stage}`)),
    observeRuleEvaluations((family) => count(`rules:${family}`)),
    observeIdentifierPasses(() => count("identifiers")),
    observeShapeVerdicts(() => count("shape-verdict")),
    observeShapePreparations(() => count("shape-preparation")),
    observeFunctionIndexes(() => count("function-index")),
    observeCallableDerivations((kind) => count(`derivation:${kind}`)),
  ];
  const started = performance.now();
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions });
  } catch (error) {
    if (!(error instanceof Reached)) throw error;
  } finally {
    for (const stop of stops) stop();
  }
  return { stages, milliseconds: performance.now() - started };
}

const ms = (value: number | undefined): string => (value === undefined ? "-" : value.toFixed(1));
const ratio = (to: number, from: number): number => (from === 0 ? (to === 0 ? 1 : Number.POSITIVE_INFINITY) : to / from);

function tableOf(label: string, found: ReadonlyMap<number, Measured>): string {
  const names = [...new Set([...found.values()].flatMap((m) => [...m.stages.keys()]))];
  const lines = [
    `${label}: stage | per k=${KS.join("/")}: counters, own ms | counters t(8)/t(4), t(16)/t(8) | nodes per k, t(8)/t(4), t(16)/t(8) | ms t(16)/t(8)`,
  ];
  for (const name of names) {
    const row = KS.map((k) => found.get(k)!.stages.get(name));
    const cells = row.map((m) => (m ? `${events(m)}, ${ms(m.exclusive)}` : "-")).join(" | ");
    const at = (k: number) => found.get(k)!.stages.get(name);
    const counters = [ratio(events(at(8) ?? EMPTY), events(at(4) ?? EMPTY)), ratio(events(at(16) ?? EMPTY), events(at(8) ?? EMPTY))];
    const time = ratio(at(16)?.exclusive ?? 0, at(8)?.exclusive ?? 0);
    const held = PER_CONFIGURATION.has(name as AnalysisStage) ? " (per-configuration, not held)" : "";
    const nodeRatios = [ratio(at(8)?.nodes ?? 0, at(4)?.nodes ?? 0), ratio(at(16)?.nodes ?? 0, at(8)?.nodes ?? 0)];
    const nodes = `${KS.map((k) => at(k)?.nodes ?? 0).join("/")}, ${nodeRatios.map((r) => r.toFixed(2)).join(", ")}`;
    lines.push(`  ${name}${held} | ${cells} | ${counters.map((r) => r.toFixed(2)).join(", ")} | ${nodes} | ${time.toFixed(2)}`);
  }
  lines.push(`  total up to the end of the first run | ${KS.map((k) => ms(found.get(k)!.milliseconds)).join(" | ")} ms`);
  return lines.join("\n");
}

const CASES = [
  { title: "C(k)", name: "stage-chain", text: shapeChain },
  { title: "nested signature chain", name: "stage-signature-chain", text: nestedSignatureChain },
] as const;

describe("every stage over all configurations", () => {
  for (const fixture of CASES) {
    it(`costs linearly in k on ${fixture.title}`, async () => {
      const found = new Map<number, Measured>();
      for (const k of KS) found.set(k, await measure(k, { name: `${fixture.name}-${k}.yaml`, text: fixture.text(k) }));
      const table = tableOf(fixture.title, found);
      console.log(table);
      for (const [from, to] of [[4, 8], [8, 16]] as const) {
        const names = new Set([...found.get(from)!.stages.keys(), ...found.get(to)!.stages.keys()]);
        for (const name of names) {
          if (PER_CONFIGURATION.has(name as AnalysisStage)) continue;
          const before = found.get(from)!.stages.get(name) ?? EMPTY;
          const after = found.get(to)!.stages.get(name) ?? EMPTY;
          const [a, b] = [events(before), events(after)];
          expect.soft(ratio(b, a), `${fixture.title}: ${name} t(${to})/t(${from}) (${a} -> ${b})\n${table}`).toBeLessThanOrEqual(RATIO);
          expect
            .soft(ratio(after.nodes, before.nodes), `${fixture.title}: ${name} nodes t(${to})/t(${from}) (${before.nodes} -> ${after.nodes})\n${table}`)
            .toBeLessThanOrEqual(RATIO);
        }
      }
      for (const k of KS) {
        expect.soft(found.get(k)!.stages.has("configurationRuns"), `${fixture.title}: k=${k} reaches its first configuration run\n${table}`).toBe(true);
      }
    }, 600_000);
  }
});

/** Each own sub-verdict's door nodes on C(k), by the depth of the shape it
 *  judges (`S<d>` at `s.next…`), up to the end of the first configuration run. */
async function subVerdictDoors(k: number): Promise<Map<number, number[]>> {
  const loaded = await loadGenerated(`stage-sub-verdict-doors-${k}.yaml`, shapeChain(k));
  const byDepth = new Map<number, number[]>();
  const stop = observeKeyCosts((cost) => {
    if (cost.kind === "run") {
      if (cost.purpose === "configuration" || cost.purpose === "unreachable") throw new Reached(`first ${cost.purpose} run done`);
      return;
    }
    if (cost.kind !== "door-nodes" || cost.focus === undefined) return;
    const depth = cost.focus.split(".").length;
    byDepth.set(depth, [...(byDepth.get(depth) ?? []), cost.nodes].sort((a, b) => a - b));
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions });
  } catch (error) {
    if (!(error instanceof Reached)) throw error;
  } finally {
    stop();
  }
  return byDepth;
}

describe("own sub-verdicts on C(k)", () => {
  // A sub-verdict's door is its read-set: its position's value, the way to it
  // an address, the next shape's boundary carved to its presence. Each shape
  // but the last names the next one; the last's door holds no `next`.
  it("hold doors of one size at every depth", async () => {
    let first: number[] | undefined;
    for (const k of [4, 8, 16]) {
      const byDepth = await subVerdictDoors(k);
      const shown = JSON.stringify([...byDepth].sort(([a], [b]) => a - b));
      expect([...byDepth.keys()].sort((a, b) => a - b), `k=${k}: ${shown}`).toEqual(Array.from({ length: k - 1 }, (_, i) => i + 2));
      first ??= byDepth.get(2)!;
      for (let depth = 2; depth < k; depth++) expect(byDepth.get(depth), `k=${k}, depth ${depth}: ${shown}`).toEqual(first);
      for (const nodes of byDepth.get(k)!) expect(nodes, `k=${k}, last depth: ${shown}`).toBeLessThanOrEqual(Math.min(...first));
    }
  }, 600_000);
});
