import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { ZONE_ATTRIBUTES } from "@telorun/sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DefinitionRegistry } from "../src/definition-registry.js";
import { idempotentInputProblems, idempotentInputsOf } from "../src/idempotent-input.js";
import { retryForFields, retryForProblems } from "../src/retry-for-slot.js";
import { conflictingRetryableMarks, misplacedRetryableCodes, retryableCodes, unretryableCodes } from "../src/retryable-codes.js";
import { validateZoneSlotDeclarations } from "../src/validate-zone-slots.js";
import { kindViolations } from "../src/zone-slot.js";

/** The vectors every analyzer answers identically —
 *  `analyzer/repeat-safety-conformance/README.md`. */
const VECTORS = JSON.parse(readFileSync(new URL("../../repeat-safety-conformance/vectors.json", import.meta.url), "utf-8")) as {
  attributes: Array<{ name: string; requires: string[] }>;
  provisions: Array<{ id: string; provides: Record<string, string>; missing: Array<{ attribute: string; requires: string }> }>;
  violations: Array<{ id: string; kinds: ResourceDefinition[]; read: string; violates: Record<string, string> }>;
  marks: Array<{ id: string; contract: Record<string, unknown>; inputs: unknown[]; problems: unknown[] }>;
  retryable: Array<{
    id: string;
    kinds: ResourceDefinition[];
    read: string;
    codes: string[];
    unretryable: string[];
    misplaced: string[];
    conflicting: unknown[];
  }>;
  retryFor: Array<{ id: string; properties: Record<string, unknown>; read: unknown; problems: unknown[] }>;
};

describe("repeat-safety conformance", () => {
  it("holds the attribute vocabulary, with what each requires", () => {
    expect([...ZONE_ATTRIBUTES.values()].map(({ name, requires }) => ({ name, requires }))).toEqual(VECTORS.attributes);
  });

  it.each(VECTORS.provisions.map((row) => [row.id, row] as const))("provision %s", (_id, row) => {
    const definition = {
      kind: "Telo.Definition",
      metadata: { name: "Holder", module: "Acme" },
      extends: "Telo.Operation",
      schema: { type: "object", properties: { invoke: { type: "object", "x-telo-provides-zone": row.provides } } },
    } as unknown as ResourceManifest;
    const found = validateZoneSlotDeclarations(definition);
    expect(found.map((issue) => issue.code)).toEqual(row.missing.map(() => "ZONE_ATTRIBUTE_INCOMPLETE"));
    row.missing.forEach(({ attribute, requires }, index) => {
      expect(found[index]!.message).toContain(`declares '${attribute}' without '${requires}'`);
    });
  });

  it.each(VECTORS.violations.map((row) => [row.id, row] as const))("violation %s", (_id, row) => {
    const registry = new DefinitionRegistry();
    for (const kind of row.kinds) registry.register(kind);
    expect(kindViolations(registry.resolve(row.read), (kind) => registry.resolve(kind))).toEqual(row.violates);
  });

  it.each(VECTORS.marks.map((row) => [row.id, row] as const))("mark %s", (_id, row) => {
    expect(idempotentInputsOf(row.contract)).toEqual(row.inputs);
    expect(idempotentInputProblems(row.contract, ["inputType"])).toEqual(row.problems);
  });

  it.each(VECTORS.retryable.map((row) => [row.id, row] as const))("retryable %s", (_id, row) => {
    const registry = new DefinitionRegistry();
    for (const kind of row.kinds) registry.register(kind);
    const resolve = (kind: string) => registry.resolve(kind);
    expect(retryableCodes(resolve(row.read)!, resolve)).toEqual(row.codes);
    expect([...registry.effectiveKind(row.read)!.retryableCodes]).toEqual(row.codes);
    expect(unretryableCodes(resolve(row.read)!, resolve)).toEqual(row.unretryable);
    expect([...registry.effectiveKind(row.read)!.unretryableCodes]).toEqual(row.unretryable);
    expect(misplacedRetryableCodes(resolve(row.read)!, resolve)).toEqual(row.misplaced);
    expect(conflictingRetryableMarks(resolve(row.read)!, resolve)).toEqual(row.conflicting);
  });

  it.each(VECTORS.retryFor.map((row) => [row.id, row] as const))("retry-for %s", (_id, row) => {
    const schema = { type: "object", properties: row.properties };
    const [site] = retryForFields(schema);
    expect(site ? { ...site.retryFor, codes: [...site.retryFor.codes.keys()] } : null).toEqual(row.read);
    expect(retryForProblems({ metadata: { name: "Worker" }, schema })).toEqual(row.problems);
  });
});
