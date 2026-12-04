import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeAnalysisRuns, observeKeyCosts } from "../src/cel-site-judgements.js";
import { observeCallableDerivations, observeFunctionIndexes, type CallableDerivation } from "../src/module-function-index.js";
import { callableChain, loadGenerated, nestedSignatureChain } from "./configuration-cost-fixtures.js";

/**
 * The function index gate: F(k), k functions chained by calls, each varying
 * under its own flag, and a value calling the first. One index reads every
 * callable over the union, and a call's key holds its callee's signature and
 * the class its flags are decided in — never the bodies below — so until the
 * first configuration run
 *
 * - one function index is built over the union, and one per configuration
 *   run (the setup run), and only the modules that build one per analysis —
 *   the union's, a configuration's, a template body's, a choice reading's and
 *   a standalone query's — construct one;
 * - each derivation (signature, flags, body program) runs at most once per
 *   class, 2k in all;
 * - derivations and key doors grow at most 2.5× per doubling of k.
 */

const KS = [4, 8, 16] as const;
const RATIO = 2.5;

class Ended extends Error {}

interface Measured {
  readonly indexes: number;
  readonly doors: number;
  readonly runs: number;
  readonly derivations: Readonly<Record<CallableDerivation, number>>;
  readonly repeated: readonly string[];
}

async function measure(k: number, chain: (k: number) => string = callableChain, name = "callable-chain"): Promise<Measured> {
  const loaded = await loadGenerated(`${name}-${k}.yaml`, chain(k));
  let indexes = 0;
  let doors = 0;
  let runs = 0;
  const derivations: Record<CallableDerivation, number> = { signature: 0, flags: 0, body: 0 };
  const seen = new Set<string>();
  const repeated: string[] = [];
  let ended = false;
  const stopIndexes = observeFunctionIndexes(() => {
    if (!ended) indexes++;
  });
  const stopDoors = observeKeyCosts((cost) => {
    if (!ended && cost.kind === "door") doors++;
  });
  const stopDerivations = observeCallableDerivations((kind, name, index) => {
    if (ended) return;
    derivations[kind]++;
    const key = `${kind} ${name}#${index}`;
    if (seen.has(key)) repeated.push(key);
    seen.add(key);
  });
  const stopRuns = observeAnalysisRuns((purpose) => {
    if (ended) return;
    if (purpose === "setup" || purpose === "whole") runs++;
    if (purpose !== "configuration" && purpose !== "unreachable") return;
    ended = true;
    throw new Ended(`F(${k}) reached its first ${purpose} run`);
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions });
  } catch (error) {
    if (!(error instanceof Ended)) throw error;
  } finally {
    stopIndexes();
    stopDoors();
    stopDerivations();
    stopRuns();
  }
  return { indexes, doors, runs, derivations, repeated };
}

const SOURCES = new URL("../src/", import.meta.url);

describe("the module functions of an analysis", () => {
  it("are indexed by one index, built only where an analysis or a standalone query starts", () => {
    const constructing: Record<string, number> = {};
    for (const entry of readdirSync(SOURCES, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const path = `${entry.parentPath ?? (entry as unknown as { path: string }).path}/${entry.name}`;
      const count = readFileSync(path, "utf8").split("new ModuleFunctionIndex(").length - 1;
      if (count > 0) constructing[path.slice(SOURCES.pathname.length).replace(/^\//, "")] = count;
    }
    expect(constructing).toEqual({
      // The union's and a configuration's.
      "analyzer.ts": 2,
      "cel-scope-query.ts": 1,
      "choice-scope.ts": 1,
      "validate-references.ts": 1,
    });
  });

  it("derive each class once, and build one index over the union and one per plain run", async () => {
    const found = new Map<number, Measured>();
    for (const k of KS) found.set(k, await measure(k));
    const table = [...found].map(([k, m]) => `k=${k} indexes=${m.indexes} runs=${m.runs} doors=${m.doors} ${JSON.stringify(m.derivations)}`).join("\n");
    const total = (m: Measured) => m.derivations.signature + m.derivations.flags + m.derivations.body;
    for (const [k, measured] of found) {
      expect.soft(measured.indexes, `indexes at k=${k}\n${table}`).toBe(1 + measured.runs);
      expect.soft(measured.repeated, `repeated at k=${k}`).toEqual([]);
      expect.soft(measured.derivations.signature, `signatures at k=${k}\n${table}`).toBeGreaterThan(0);
      for (const kind of ["signature", "flags", "body"] as const) {
        expect.soft(measured.derivations[kind], `${kind} at k=${k}\n${table}`).toBeLessThanOrEqual(2 * k);
      }
    }
    for (const [from, to] of [[4, 8], [8, 16]] as const) {
      expect.soft(total(found.get(to)!) / total(found.get(from)!), `t(${to})/t(${from})\n${table}`).toBeLessThanOrEqual(RATIO);
      expect.soft(found.get(to)!.doors / found.get(from)!.doors, `doors(${to})/doors(${from})\n${table}`).toBeLessThanOrEqual(RATIO);
    }
  }, 240_000);

  it("read a chain of k nested signature shapes with the key doors growing at most 2.5× per doubling", async () => {
    const doors = new Map<number, number>();
    for (const k of KS) {
      const measured = await measure(k, nestedSignatureChain, "nested-signature-chain");
      expect(measured.doors, `doors at k=${k}`).toBeGreaterThan(0);
      doors.set(k, measured.doors);
    }
    const table = [...doors].map(([k, count]) => `k=${k} doors=${count}`).join("\n");
    for (const [from, to] of [[4, 8], [8, 16]] as const) {
      expect.soft(doors.get(to)! / doors.get(from)!, `doors(${to})/doors(${from})\n${table}`).toBeLessThanOrEqual(RATIO);
    }
  }, 240_000);
});
