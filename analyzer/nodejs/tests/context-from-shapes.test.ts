import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/**
 * A named shape referenced inside a property map `x-telo-context-from` reads is
 * resolved in the scope of the module that wrote it — for a template body's
 * entry, the defining module — and one naming nothing is reported as a
 * reference finding at the written `$ref`.
 */
describe("x-telo-context-from over named-shape references", () => {
  it("types a body entry's binding through the defining module's imports and reports what names nothing", async () => {
    const loaded = await loadFile(join(ROOT, "analyzer/nodejs/tests/__fixtures__/context-from-shapes/telo.yaml"));
    const findings = new StaticAnalyzer()
      .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions })
      .filter((d) => d.severity === 1)
      .map((d) => `${d.code} ${(d.data as { path?: string } | undefined)?.path}: ${d.message}`);
    expect(findings).toEqual([
      "CEL_UNKNOWN_FIELD resources[0].reply: Telo.Definition/Echo: !cel: 'body.window.length' is not defined (available: range, inner)",
      "SCHEMA_TYPE_REF_UNRESOLVED resources[1].fields.window.$ref: Telo.Definition/Echo: schema $ref 'telo://Sp/Nope' resolves to module 'Spans', which declares no Telo.Type named 'Nope'.",
      "SCHEMA_TYPE_REF_UNKNOWN_ALIAS resources[2].fields.window.$ref: Telo.Definition/Echo: schema $ref 'telo://Nada/Window' — 'Nada' is not 'Self' or a Telo.Import in this module. Declare the import or correct the authority.",
    ]);
  }, 120_000);
});
