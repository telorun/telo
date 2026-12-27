import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ResourceDefinition } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { DefinitionRegistry } from "../src/definition-registry.js";
import { ROOT } from "./configuration-corpus.js";

interface Row {
  id: string;
  definitions: ResourceDefinition[];
  shapes?: Record<string, Record<string, unknown>>;
  effective: Record<string, unknown>;
}

const { rows } = JSON.parse(readFileSync(join(ROOT, "analyzer/author-schema-conformance/vectors.json"), "utf8")) as { rows: Row[] };

describe("the effective author schema of a kind", () => {
  it.each(rows.map((row) => [row.id, row] as const))("%s", (_id, { definitions, shapes, effective }) => {
    const defs = new DefinitionRegistry();
    const documents = definitions.map((d) => ({ ...d, metadata: { ...d.metadata, module: "Acme" } }) as ResourceDefinition);
    const written = structuredClone(documents);
    for (const document of documents) defs.register(document);
    for (const [id, shape] of Object.entries(shapes ?? {})) defs.registerNamedTypeSchema(id, shape);
    const answered = Object.fromEntries(Object.keys(effective).map((kind) => [kind, defs.effectiveKind(kind)?.schema]));
    expect(answered).toEqual(effective);
    // Folding a chain leaves each definition as its author wrote it.
    expect(documents).toEqual(written);
  });
});
