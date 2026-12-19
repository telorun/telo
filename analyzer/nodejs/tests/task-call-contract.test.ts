import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/** A task is entered with no arguments and answers nothing: a call passing it
 *  arguments, a slot declaring what it passes or reads of the answer, and a read
 *  of its answer are each refused. */

const app = { kind: "Telo.Application", metadata: { name: "App" } };
const task = {
  kind: "Telo.Definition",
  metadata: { name: "Job", module: "App" },
  extends: "Telo.Task",
  controllers: ["pkg:npm/job@1.0.0"],
  schema: { type: "object" },
};
const job = { kind: "App.Job", metadata: { name: "job" } };
const sequence = (step: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  kind: "Telo.Sequence",
  metadata: { name: "flow" },
  steps: [{ name: "go", invoke: makeTaggedSentinel("ref", "job"), ...step }],
  ...extra,
});

const findings = (...docs: unknown[]) =>
  new StaticAnalyzer()
    .analyze(withSyntheticPositions([app, task, job, ...docs] as ResourceManifest[]))
    .filter((d) => d.severity === 1)
    .map((d) => [d.code, (d.data as { path?: string }).path, d.message]);

describe("a call to a task", () => {
  it("is refused at the reference when it passes arguments", () => {
    expect(findings(sequence({ inputs: { limit: 1 } }))).toEqual([
      [
        "REFERENCE_KIND_MISMATCH",
        "steps[0].invoke",
        "Telo.Sequence/flow: reference at 'steps[0].invoke' → 'job' extends 'Telo.Task', which is entered with no " +
          "arguments, but the call passes arguments at 'steps[0].inputs' — a call passing arguments takes a 'Telo.Operation'.",
      ],
    ]);
  });

  it("passes with no arguments, or an empty map", () => {
    expect(findings(sequence({}))).toEqual([]);
    expect(findings(sequence({ inputs: {} }))).toEqual([]);
  });

  it("reads null as its answer", () => {
    const reads = findings(
      sequence({}, { outputs: makeTaggedSentinel("cel", "steps.go.result.count") }),
    );
    expect(reads.map(([code, path]) => [code, path])).toEqual([["CEL_TYPE_ERROR", "outputs"]]);
  });
});

describe("a slot admitting a task", () => {
  const holder = (ref: Record<string, unknown>) => ({
    kind: "Telo.Definition",
    metadata: { name: "Holder", module: "App" },
    extends: "Telo.Operation",
    controllers: ["pkg:npm/holder@1.0.0"],
    schema: { type: "object", properties: { target: { "x-telo-ref": { kind: "Telo.Executable", use: "call", ...ref } } } },
  });

  it("declares nothing its holder passes and nothing about an answer", () => {
    const codes = [
      [{ inputType: { properties: { limit: { type: "integer" } } } }, "X_TELO_REF_INVALID_INPUT_TYPE"],
      [{ outputType: { type: "object" } }, "X_TELO_REF_INVALID_OUTPUT_TYPE"],
    ] as const;
    for (const [ref, code] of codes) {
      expect(findings(holder(ref)).map(([found, path]) => [found, path]), code).toEqual([[code, "schema.properties.target"]]);
    }
  });

  it("is free to name an operation where its holder passes arguments", () => {
    const operation = { ...holder({}), schema: { type: "object", properties: { target: { "x-telo-ref": { kind: "Telo.Operation", use: "call", inputType: { properties: { limit: { type: "integer" } } } } } } } };
    expect(findings(operation)).toEqual([]);
  });
});
