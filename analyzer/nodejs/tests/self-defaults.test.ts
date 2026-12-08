import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import type { AnalysisDiagnostic } from "../src/types.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/**
 * A body entry receives what the kernel's `self` holds: a member the consumer
 * leaves out is its schema default at every position validation fills one, so
 * a rule on the entry judges that default rather than failing to read it.
 */
const FIXTURES = join(ROOT, "analyzer/nodejs/tests/__fixtures__/self-defaults");

async function analyze(app: string): Promise<AnalysisDiagnostic[]> {
  const loaded = await loadFile(join(FIXTURES, app, "telo.yaml"));
  return new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
}

/** Every error and warning, as `[code, resource, message]`, sorted. */
const reported = (found: AnalysisDiagnostic[]) =>
  found
    .filter((d) => d.severity === 1 || d.severity === 2)
    .map((d) => [d.code, (d.data as { resource?: { name?: string } }).resource?.name, d.message.replace(/^[^:]*: /, "")])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

const violated = (name: string, kind: string, entry: string, message: string) => [
  "RESOURCE_RULE_VIOLATED",
  name,
  `\`${kind}\` body entry \`${entry}\`: ${message}`,
];

describe("a forward view fills self's defaults by the one rule", () => {
  it("judges the default a body entry receives at every position the rule fills, an `if` decided as the kernel decides it", async () => {
    const stores = "stores on an engine other than memory.";
    expect(reported(await analyze("app"))).toEqual(
      [
        violated("chosen", "Kinds.Whole", "journal", `${stores} (when variables.flag1 is false)`),
        violated("facade", "Kinds.Facade", "journal", stores),
        violated("listed", "Kinds.Listed", "pool", "pools a member on an engine other than memory."),
        violated("looped", "Kinds.Looped", "journals[0]", stores),
        violated("outer", "SelfDefaults.Whole", "journal", stores),
        violated("tables", "Kinds.Tables", "echo", "echoes an engine other than memory."),
        violated("viaAllOf", "Kinds.ViaAllOf", "journal", stores),
        violated("viaRef", "Kinds.ViaRef", "journal", stores),
        violated("whole", "Kinds.Whole", "journal", stores),
        // `else` fills memory for `inMemory`; `modeAtCreation`'s mode is known
        // only once it is created, so nothing is decided on it.
        ["SCHEMA_VIOLATION", "onDisk", "`Kinds.Moded` body entry `strict`, field `engine`: /engine must be equal to one of the allowed values (memory)"],
        // The kernel leaves a per-call mode compiled: neither branch fills.
        ["SCHEMA_VIOLATION", "modePerCall", "`Kinds.LateModed` body entry `strict`, field `engine`: / is missing required property 'engine'"],
      ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
  }, 120_000);

  it("reports a required member left out as its schema finding, never as the rule's defect", async () => {
    expect(reported(await analyze("missing"))).toEqual([
      ["SCHEMA_VIOLATION", "bare", "/storage is missing required property 'size'"],
      [
        "SCHEMA_VIOLATION",
        "unsized",
        "'storage' is forwarded into the Kinds.Journal (SelfDefaults.Journal) entry 'journal' as 'storage', which checks it as its own field — /storage is missing required property 'size'",
      ],
    ]);
  }, 120_000);
});
