import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

/**
 * An Application's inline sink declarations are named in the module the
 * Application is, whatever the module's choices decide.
 */
describe("an Application's inline sink beside a choice", () => {
  it("is found by its reference", async () => {
    const loaded = await loadGenerated(
      "application-sink-with-choice.yaml",
      [
        "kind: Telo.Application",
        "metadata: { name: Acme }",
        "variables:",
        "  trace: { env: TRACE, type: boolean, default: false }",
        "logging:",
        "  sinks:",
        "    - sink: { kind: Telo.FileSink, destination: spans.jsonl, encoding: json }",
        '      when: !cel "variables.trace"',
        "targets:",
        "  - !ref main",
        "---",
        "kind: Telo.Sequence",
        "metadata: { name: main }",
        "steps:",
        "  - { name: done, value: 1 }",
        "--- !if",
        "metadata: { name: pick }",
        'if: !cel "variables.trace"',
        "then: { kind: Telo.Value, value: 1 }",
        "else: { kind: Telo.Value, value: 2 }",
      ].join("\n"),
    );
    const found = new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    expect(found.filter((d) => d.code === "UNRESOLVED_REFERENCE").map((d) => d.message)).toEqual([]);
  });
});
