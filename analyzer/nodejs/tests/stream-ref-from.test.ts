import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import type { AnalysisDiagnostic } from "../src/types.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/**
 * A slot's holder passing arguments of its own (`x-telo-ref` `inputType`), a
 * binding typed from the slot target's output through a type tail (`*` the
 * element of a stream, a name a member), and a text whose values come from
 * that binding (`x-telo-text-values-from` scope paths).
 */

const FIXTURE = join(ROOT, "analyzer/nodejs/tests/__fixtures__/context-ref-from/stream/telo.yaml");

async function analysis(): Promise<AnalysisDiagnostic[]> {
  const loaded = await loadFile(FIXTURE);
  return new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
}

const findings = (diagnostics: AnalysisDiagnostic[]) =>
  diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { resource?: { name?: string } }).resource?.name} ${(d.data as { path?: string }).path}: ${d.message}`)
    .sort();

describe("a holder's own inputs and a binding typed from its target's stream", () => {
  it("types the stream's item, judges the call as both sides together, and the text against the binding", async () => {
    expect(findings(await analysis())).toEqual([
      // A member past `*`: each sample's labels.
      "CEL_UNKNOWN_FIELD labelsPastElement check: Acme.Probe/labelsPastElement: !cel: 'labels.regoin' is not defined (available: service, region)",
      "CEL_UNKNOWN_FIELD misspeltLabel condition: Acme.Rule/misspeltLabel: !cel: 'sample.labels.servce' is not defined (available: service, region)",
      // `*` over one sample, no collection: the node's own keywords.
      "CEL_UNKNOWN_FIELD notACollection check: Acme.Peek/notACollection: !cel: 'item.value' is not defined (available: known)",
      "CONTRACT_INPUTS_MISMATCH timeRefused source: Acme.Rule/timeRefused: the slot at 'source' passes 'time' itself, which counted's declared inputType does not accept: /: value type mismatch — what the slot passes as 'time' is 'Telo.Timestamp', counted's inputType member 'time' expects 'integer'.",
      "CONTRACT_INPUTS_MISMATCH timeWrittenTwice inputs.time: Acme.Rule/timeWrittenTwice: 'time' is passed to requests by the slot at 'source' itself, so the 'inputs:' map may not write it — the call would carry it twice. Remove it from the map.",
      "CONTRACT_SLOT_INPUTS_UNSATISFIABLE windowMissing source: Acme.Rule/windowMissing: windowed requires 'window', which neither the slot at 'source' passes itself (it passes 'time') nor a map supplies — none is written. Write them in 'inputs:' at 'inputs'.",
      "MESSAGE_PLACEHOLDER_UNBOUND unboundPlaceholder annotations.summary: Acme.Rule/unboundPlaceholder: the text at 'annotations.summary' is refused: no value is given for reasn, which the message reads, but this text is formatted with the values its sources give — 'sample/labels' gives {$service}; 'sample/value' gives {$value} — name only those.",
      // `x-telo-value-schema-from` reads the same type tail.
      "SCHEMA_VIOLATION baselineMisfit labels.service: Acme.Baseline/baselineMisfit: `labels` does not satisfy the type declared at `source.outputType.*.labels`: / is missing required property 'service'",
    ]);
  }, 120_000);
});
