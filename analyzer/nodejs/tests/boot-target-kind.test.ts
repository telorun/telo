import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/**
 * A boot target takes an executable — a `Telo.Operation` or a `Telo.Task` — or a
 * `Telo.Service`, and the check holds whatever the analysis loaded: it once gave
 * up whenever no kind implementing the target was loaded, precisely the case
 * where every boot target in the app is wrong.
 *
 * The leniency it replaces is real, so both halves are asserted: a candidate
 * whose own ancestry is fully loaded is judged, and one whose ancestry reaches a
 * kind this analysis never saw is not.
 */

const invocableDef = {
  kind: "Telo.Definition",
  metadata: { name: "Script", module: "javascript" },
  extends: "Telo.Operation",
  schema: { type: "object", additionalProperties: true },
} as unknown as ResourceManifest;

const runnableDef = {
  kind: "Telo.Definition",
  metadata: { name: "Sequence", module: "run" },
  extends: "Telo.Task",
  schema: { type: "object", additionalProperties: true },
} as unknown as ResourceManifest;

/** A kind whose parent is not in the analysis — the partial context the old
 *  blanket leniency existed for. */
const orphanDef = {
  kind: "Telo.Definition",
  metadata: { name: "Task", module: "vendor" },
  extends: "Absent.Base",
  schema: { type: "object", additionalProperties: true },
} as unknown as ResourceManifest;

function analyze(targets: unknown[], docs: ResourceManifest[]): string[] {
  const app = {
    kind: "Telo.Application",
    metadata: { name: "App" },
    targets,
  } as unknown as ResourceManifest;
  return new StaticAnalyzer()
    .analyze(withSyntheticPositions([app, ...docs]))
    .filter((d) => d.code === "REFERENCE_KIND_MISMATCH")
    .map((d) => d.message);
}

const script = { kind: "javascript.Script", metadata: { name: "script" } } as unknown as ResourceManifest;
const sequence = { kind: "run.Sequence", metadata: { name: "pipeline" } } as unknown as ResourceManifest;
const task = { kind: "vendor.Task", metadata: { name: "task" } } as unknown as ResourceManifest;

const providerDef = {
  kind: "Telo.Definition",
  metadata: { name: "Config", module: "config" },
  extends: "Telo.Provider",
  schema: { type: "object", additionalProperties: true },
} as unknown as ResourceManifest;
const config = { kind: "config.Config", metadata: { name: "config" } } as unknown as ResourceManifest;

describe("a boot target's kind", () => {
  it("accepts an operation, which a boot list invokes once", () => {
    expect(analyze([makeTaggedSentinel("ref", "script")], [invocableDef, script])).toEqual([]);
  });

  it("rejects a provider, naming its role and the roles a boot entry takes", () => {
    expect(analyze([makeTaggedSentinel("ref", "config")], [providerDef, config])).toEqual([
      "Telo.Application/App: reference at 'targets[0]' → 'config.Config' extends 'Telo.Provider', not 'Telo.Executable' or " +
        "'Telo.Service' — 'Telo.Executable' takes a 'Telo.Operation' or a 'Telo.Task'",
    ]);
  });

  it("names the role a kind inherits along extends", () => {
    const wrapperDef = {
      kind: "Telo.Definition",
      metadata: { name: "Wrapper", module: "config" },
      extends: "config.Config",
      schema: { type: "object", additionalProperties: true },
    } as unknown as ResourceManifest;
    const wrapper = { kind: "config.Wrapper", metadata: { name: "wrapper" } } as unknown as ResourceManifest;
    const [message] = analyze([makeTaggedSentinel("ref", "wrapper")], [providerDef, wrapperDef, wrapper]);
    expect(message).toContain("'config.Wrapper' extends 'Telo.Provider', not 'Telo.Executable'");
  });

  it("accepts a task", () => {
    expect(analyze([makeTaggedSentinel("ref", "pipeline")], [runnableDef, sequence])).toEqual([]);
  });

  // The case a "does it have a dot" rule got wrong. A kind reached through a
  // DECLARED alias that this analysis could not resolve is partial context — the
  // import's definitions are simply not here — while a prefix naming no import
  // is a bad name, and the two are told apart by asking the alias scope.
  it("says nothing about an unresolved kind reached through a declared alias", () => {
    const app = {
      kind: "Telo.Application",
      metadata: { name: "App" },
      targets: [makeTaggedSentinel("ref", "writer")],
    } as unknown as ResourceManifest;
    const imp = {
      kind: "Telo.Import",
      metadata: { name: "Console", resolvedModule: "console" },
      source: "../console",
    } as unknown as ResourceManifest;
    const writer = {
      kind: "Console.WriteLine",
      metadata: { name: "writer" },
    } as unknown as ResourceManifest;
    const messages = new StaticAnalyzer()
      .analyze(withSyntheticPositions([app, imp, writer]))
      .filter((d) => d.code === "REFERENCE_KIND_MISMATCH");
    expect(messages).toEqual([]);
  });

  it("says nothing about a kind whose own ancestry is not loaded", () => {
    expect(analyze([makeTaggedSentinel("ref", "task")], [orphanDef, task])).toEqual([]);
  });

  // The guard is about the candidate, so it holds for a CONCRETE target too:
  // the missing hop is exactly where the kind it does not appear to reach could
  // have been declared.
  it("says nothing about an unloaded ancestry at a concrete target either", () => {
    const concreteTarget = {
      kind: "Telo.Definition",
      metadata: { name: "Pool", module: "db" },
      extends: "Telo.Provider",
      schema: {
        type: "object",
        properties: { pool: { "x-telo-ref": "db.Pool", type: "object" } },
      },
    } as unknown as ResourceManifest;
    const holderDef = {
      kind: "Telo.Definition",
      metadata: { name: "Holder", module: "db" },
      extends: "Telo.Task",
      schema: {
        type: "object",
        properties: { pool: { "x-telo-ref": "db.Pool", type: "object" } },
      },
    } as unknown as ResourceManifest;
    const holder = {
      kind: "db.Holder",
      metadata: { name: "holder" },
      pool: makeTaggedSentinel("ref", "task"),
    } as unknown as ResourceManifest;
    const app = { kind: "Telo.Application", metadata: { name: "App" } } as unknown as ResourceManifest;
    const messages = new StaticAnalyzer()
      .analyze(withSyntheticPositions([app, concreteTarget, holderDef, orphanDef, task, holder]))
      .filter((d) => d.code === "REFERENCE_KIND_MISMATCH");
    expect(messages).toEqual([]);
  });
});

describe("a boot target naming nothing", () => {
  it("is UNRESOLVED_REFERENCE at the target's own path", () => {
    const app = {
      kind: "Telo.Application",
      metadata: { name: "App" },
      targets: [makeTaggedSentinel("ref", "nosuch")],
    } as unknown as ResourceManifest;
    const unresolved = new StaticAnalyzer()
      .analyze(withSyntheticPositions([app]))
      .filter((d) => d.code === "UNRESOLVED_REFERENCE")
      .map((d) => (d.data as { path?: string }).path);
    expect(unresolved).toEqual(["targets[0]"]);
  });
});
