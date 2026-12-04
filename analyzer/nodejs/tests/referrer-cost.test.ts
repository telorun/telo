import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeReferenceWalks } from "../src/call-graph.js";
import { keyIsOpen, observeAnalysisRuns, observeKeyCosts } from "../src/cel-site-judgements.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

/**
 * A key's door answers the referrers of a declaration from the declarations'
 * references, walked once each: R(n)'s keys walk each declaration once and
 * their doors grow linearly — counted, never timed, so every machine agrees.
 * Its own file, so no heavier test shares its heap.
 */

/** R(n): `n` buckets, each claimed by exactly two claims under a rule reading
 *  the bucket's other claims, and one declaration a variable varies. */
function referrerScale(n: number): string {
  const lines = [
    "kind: Telo.Application",
    "metadata: { name: ReferrerScale }",
    "variables:",
    "  flag1: { env: FLAG_1, type: boolean, default: false }",
    "---",
    "kind: Telo.Definition",
    "metadata: { name: Bucket }",
    "capability: Telo.Provider",
    "controllers: [pkg:npm/none@0.0.0]",
    "schema: { type: object, properties: { label: { type: string } } }",
    "---",
    "kind: Telo.Definition",
    "metadata: { name: Claim }",
    "capability: Telo.Provider",
    "controllers: [pkg:npm/none@0.0.0]",
    "schema:",
    "  type: object",
    "  properties:",
    "    bucket: { x-telo-ref: { kind: Self.Bucket, use: dependency } }",
    "    name: { type: string }",
    "  x-telo-resource-rules:",
    "    - coReferrers: /bucket",
    '      condition: !cel "!coReferrers.exists(o, o.name == self.name)"',
    "      code: CLAIM_NAME_DUPLICATE",
    "      message: claims a name another claim on this bucket claims.",
    "---",
    "kind: Self.Bucket",
    "metadata: { name: varying }",
    "label: !if",
    '  if: !cel "variables.flag1"',
    "  then: on",
    "  else: off",
  ];
  for (let i = 0; i < n; i++) {
    lines.push("---", "kind: Self.Bucket", `metadata: { name: bucket${i} }`);
    for (const side of ["a", "b"]) {
      lines.push("---", "kind: Self.Claim", `metadata: { name: claim${i}${side} }`, `bucket: !ref bucket${i}`, `name: ${side}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

class Ended extends Error {}

describe("R(n), n buckets each claimed twice under a co-referrer rule", () => {
  it("walks each bucket and claim once in its keys, whose key doors grow at most 2.5× per doubling", async () => {
    /** Until the first configuration run: the walks of R(n)'s declarations,
     *  those made while a key is open, and the key doors. */
    const measure = async (n: number) => {
      const loaded = await loadGenerated(`referrer-scale-${n}.yaml`, referrerScale(n));
      let keyWalks = 0;
      let walks = 0;
      let doors = 0;
      let ended = false;
      const stopWalks = observeReferenceWalks((declaration) => {
        const name = (declaration as ResourceManifest).metadata?.name;
        if (ended || typeof name !== "string" || !/^(bucket|claim)\d+[ab]?$/.test(name)) return;
        walks++;
        if (keyIsOpen()) keyWalks++;
      });
      const stopDoors = observeKeyCosts((cost) => {
        if (ended || cost.kind !== "door") return;
        doors++;
      });
      const stopRuns = observeAnalysisRuns((purpose) => {
        if (ended || (purpose !== "configuration" && purpose !== "unreachable")) return;
        ended = true;
        throw new Ended(`R(${n}) reached its first ${purpose} run`);
      });
      try {
        new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions });
      } catch (error) {
        if (!(error instanceof Ended)) throw error;
      } finally {
        stopWalks();
        stopDoors();
        stopRuns();
      }
      return { keyWalks, walks, doors };
    };
    // Warmed up first, so the smallest case is not the one compiling the analyzer.
    await measure(50);
    const measured = new Map<number, Awaited<ReturnType<typeof measure>>>();
    for (const n of [100, 200, 400]) measured.set(n, await measure(n));
    const table = [...measured]
      .map(([n, m]) => `n=${n} key walks=${m.keyWalks} walks=${m.walks} doors=${m.doors}`)
      .join("\n");
    for (const [n, m] of measured) {
      expect(m.doors, table).toBeGreaterThanOrEqual(2 * n);
      expect(m.keyWalks, table).toBe(3 * n);
    }
    for (const [from, to] of [[100, 200], [200, 400]] as const) {
      expect(measured.get(to)!.doors / measured.get(from)!.doors, table).toBeLessThanOrEqual(2.5);
    }
  }, 300_000);
});
