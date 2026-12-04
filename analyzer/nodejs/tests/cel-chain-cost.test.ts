import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeAnalysisRuns, observeKeyCosts } from "../src/cel-site-judgements.js";
import { celChain, loadGenerated, signatureChain } from "./configuration-cost-fixtures.js";

/**
 * The CEL chain gate: E(k), a template body reading `self.s.next…next.x + 1`
 * through k named shapes each varying in a member the read never reaches, and
 * `self.s.y + 1` beside it. A CEL site holds none of those shapes up front: it
 * answers each with its witness's class and is split only on a shape whose
 * classes differ at a node the check read, so
 *
 * - each site is judged at most 3 times, whatever k, and the evaluations
 *   at most 2.5× per doubling of k;
 * - analysed whole, the chain is one `CEL_TYPE_ERROR`, under `Sk`'s string
 *   class, and the read beside it one under `S1`'s.
 *
 * Each case ends when the analysis's first configuration or dead-branch run
 * starts, or when a site is judged more often than its bound.
 */

const KS = [1, 4, 8, 16] as const;
const RATIO = 2.5;
const DOORS = 3;

class Ended extends Error {}

/** The CEL door evaluations of each site. */
async function measure(k: number): Promise<ReadonlyMap<string, number>> {
  const loaded = await loadGenerated(`cel-chain-${k}.yaml`, celChain(k));
  const doors = new Map<string, number>();
  let ended = false;
  const stop = observeKeyCosts((cost) => {
    if (ended || cost.kind !== "door" || cost.family !== "cel") return;
    const field = /value\.(chain|first)/.exec(cost.site)?.[1] ?? cost.site;
    doors.set(field, (doors.get(field) ?? 0) + 1);
    if (doors.get(field)! > DOORS) {
      ended = true;
      throw new Ended(`E(${k}) judged ${field} more than ${DOORS} times`);
    }
  });
  const stopRuns = observeAnalysisRuns((purpose) => {
    if (ended || (purpose !== "configuration" && purpose !== "unreachable")) return;
    ended = true;
    throw new Ended(`E(${k}) reached its first ${purpose} run`);
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions });
  } catch (error) {
    if (!(error instanceof Ended)) throw error;
  } finally {
    stop();
    stopRuns();
  }
  return doors;
}

/** Every `CEL_TYPE_ERROR` of E(k), analysed whole. */
async function typeErrors(k: number): Promise<string[]> {
  const loaded = await loadGenerated(`cel-chain-${k}.yaml`, celChain(k));
  return new StaticAnalyzer()
    .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions })
    .filter((d) => d.code === "CEL_TYPE_ERROR")
    .map((d) => `${(d.data as { path?: string } | undefined)?.path}: ${d.message}`);
}

describe("a CEL read through a chain of k varying named shapes", () => {
  it("is judged a bounded number of times", async () => {
    const found = new Map<number, Awaited<ReturnType<typeof measure>>>();
    for (const k of KS) found.set(k, await measure(k));
    const table = [...found].map(([k, doors]) => `k=${k} doors=${JSON.stringify([...doors])}`).join("\n");
    const total = (doors: ReadonlyMap<string, number>) => (doors.get("chain") ?? 0) + (doors.get("first") ?? 0);
    for (const [k, doors] of found) {
      for (const field of ["chain", "first"]) {
        expect.soft(doors.get(field) ?? 0, `${field} doors at k=${k}\n${table}`).toBeGreaterThan(0);
        expect.soft(doors.get(field) ?? 0, `${field} doors at k=${k}\n${table}`).toBeLessThanOrEqual(DOORS);
      }
    }
    for (const [from, to] of [[4, 8], [8, 16]] as const) {
      expect.soft(total(found.get(to)!) / total(found.get(from)!), `t(${to})/t(${from})\n${table}`).toBeLessThanOrEqual(RATIO);
    }
  }, 240_000);

  it("is one finding per site, under the class of the shape whose read differs", async () => {
    for (const k of [1, 4]) {
      expect(await typeErrors(k)).toEqual([
        `resources[0].value.chain: Telo.Definition/Route: !cel: no "+" is declared over string, int (when variables.flag${k} is false)`,
        `resources[0].value.first: Telo.Definition/Route: !cel: no "+" is declared over string, int (when variables.flag1 is false)`,
      ]);
    }
  }, 120_000);
});

describe("a module call whose signature names a varying shape", () => {
  it("judges each site as often as what it reads differs, whatever k", async () => {
    const found = new Map<number, Record<string, number>>();
    for (const k of [1, 2, 4, 8]) {
      const loaded = await loadGenerated(`signature-chain-${k}.yaml`, signatureChain(k));
      const doors: Record<string, number> = {};
      const stop = observeKeyCosts((cost) => {
        if (cost.kind !== "door" || cost.family !== "cel") return;
        const [, name, , path] = JSON.parse(cost.site) as string[];
        doors[`${name}.${path}`] = (doors[`${name}.${path}`] ?? 0) + 1;
      });
      try {
        new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions });
      } finally {
        stop();
      }
      found.set(k, doors);
    }
    // The body's fit to `returns` and the `amount` read read nothing that
    // differs between the shapes' classes; `note` is typed differently by
    // `Money`'s two.
    for (const [k, doors] of found) {
      expect.soft(doors, `k=${k}`).toEqual({ "price.body": 1, "tag.body": 1, "amount.value": 1, "note.value": 2 });
    }
  }, 120_000);

  it("reports a body's misfit and a member's under the class that refuses each", async () => {
    const loaded = await loadGenerated("signature-chain-4.yaml", signatureChain(4));
    const found = new StaticAnalyzer()
      .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions })
      .map((d) => `${d.code} ${(d.data as { path?: string } | undefined)?.path}: ${d.message}`);
    expect(found).toEqual([
      "FUNCTION_RETURN_MISMATCH body: Telo.Function/tag: CEL at 'body' returns 'string' but 'returns' declares 'object'. (when variables.flag1 is false)",
      'CEL_TYPE_ERROR value: Telo.Value/note: !cel: no "+" is declared over string, int (when variables.flag1 is true)',
    ]);
  }, 60_000);
});
