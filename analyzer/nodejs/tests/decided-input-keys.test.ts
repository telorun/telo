import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeKeyCosts } from "../src/cel-site-judgements.js";
import { costApplication, loadGenerated } from "./configuration-cost-fixtures.js";

/** Keys judged per site of each family — CEL, own-check (`schema`) and
 *  relation — for each resource named in a site id. */
async function keysBySite(name: string, text: string): Promise<Map<string, number>> {
  const loaded = await loadGenerated(name, text);
  const keys = new Map<string, number>();
  const stop = observeKeyCosts((cost) => {
    if (cost.kind !== "cel" && cost.kind !== "schema" && cost.kind !== "relation") return;
    const site = `${cost.kind} ${cost.site}`;
    keys.set(site, (keys.get(site) ?? 0) + 1);
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
  } finally {
    stop();
  }
  return keys;
}

/** The keys of `resource`'s sites, by family and site. */
function keysOf(keys: ReadonlyMap<string, number>, resource: string): Map<string, number> {
  return new Map([...keys].filter(([site]) => site.includes(`"${resource}"`)));
}

describe("a module input a configuration decides", () => {
  // Every resource of `reached` reads every dimension: `variables.a` alone at
  // two configurations, `variables.a + variables.b + …` from four on.
  it("keys each site of a resource reading every dimension once, whatever the configurations", async () => {
    const resources = 30;
    for (const configurations of [1, 2, 4, 8, 16] as const) {
      const keys = await keysBySite(
        `decided-input-keys-reached-${configurations}.yaml`,
        costApplication("reached", configurations, resources),
      );
      // r1 and r2 read the dimensions and hold no choice at any count.
      for (const resource of ["r1", "r2"]) {
        const sites = keysOf(keys, resource);
        expect([...sites.keys()].map((site) => site.split(" ")[0]).sort()).toEqual(["cel", "relation", "relation", "schema"]);
        // A bare chain's result is the value the configuration decides: its
        // CEL key's result origin, its own check's literal and its slot fit
        // each split on the one dimension it reads.
        const perSite = configurations === 2 ? 2 : 1;
        for (const [site, count] of sites) expect(count, `${configurations} configurations: ${site}`).toBe(perSite);
      }
    }
  }, 240_000);

  const fixture = (value: string) =>
    [
      "kind: Telo.Application",
      "metadata: { name: Keys }",
      "variables:",
      "  a: { env: A, type: string, enum: [x, y], default: x }",
      "  b: { env: B, type: string, enum: [x, y], default: x }",
      "  c: { env: C, type: string, enum: [x, y], default: x }",
      "---",
      "kind: Telo.Definition",
      "metadata: { name: Mode }",
      "capability: Telo.Invocable",
      "schema: { type: object, properties: { mode: { type: string, enum: [x] } } }",
      "resources:",
      '  - { kind: Telo.Value, metadata: { name: main }, value: !cel "self.mode" }',
      "invoke: !ref main",
      "---",
      "kind: Keys.Mode",
      "metadata: { name: probe }",
      `mode: ${value}`,
      "---",
      "kind: Telo.Value",
      "metadata: { name: choices }",
      "value:",
      ...["a", "b", "c"].map((name) => `  - !switch { switch: !cel "variables.${name}", cases: { x: 1, y: 2 } }`),
      "",
    ].join("\n");

  it("checks a whole-value chain at a slot with an enum once per value of its one dimension, not per configuration", async () => {
    const keys = keysOf(await keysBySite("decided-input-keys-chain.yaml", fixture('!cel "variables.a"')), "probe");
    expect(keys.get('schema ["Keys.Mode","probe",' + JSON.stringify(locationOf(keys)) + ",[]]")).toBe(2);
  }, 120_000);

  it("types a site testing two dimensions' values jointly once per pair of their values", async () => {
    const keys = keysOf(
      await keysBySite("decided-input-keys-joint.yaml", fixture(`!cel "variables.a == 'x' && variables.b == 'x' ? 'x' : 'x'"`)),
      "probe",
    );
    expect(keys.get('cel ["Keys.Mode","probe",' + JSON.stringify(locationOf(keys)) + ',"mode"]')).toBe(4);
  }, 120_000);
});

/** The file every site of a generated fixture is declared in. */
function locationOf(keys: ReadonlyMap<string, number>): string {
  const site = [...keys.keys()].find((each) => each.startsWith("cel "))!;
  return (JSON.parse(site.slice("cel ".length)) as unknown[])[2] as string;
}
