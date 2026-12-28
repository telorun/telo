import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { isDocumentKind, readCatalogKeys } from "../src/catalog-keys.js";

// Internal: that no slot is missed can be told only from the kinds, and a missed one would let a
// saved dashboard bring its own dataset or mark, and nobody be asked whether its author may use it.

interface Kind {
  kind?: string;
  metadata?: { name: string };
  schema?: Schema;
}
type Schema = { [key: string]: unknown };

const documentsOf = (module: string): Kind[] =>
  parseAllDocuments(readFileSync(new URL(`../../../${module}/telo.yaml`, import.meta.url), "utf8"), { logLevel: "silent" }).map((document) => document.toJS() as Kind);

const modules: Record<string, Kind[]> = { Dashboards: documentsOf("dashboard"), Visualization: documentsOf("visualization"), SemanticLayer: documentsOf("semantic-layer") };

/** Every reference slot below a schema that does more than read a declaration, by its path. */
function slotsOf(schema: unknown, module: string, path: string[] = []): string[][] {
  if (typeof schema !== "object" || schema === null) return [];
  const { $ref, properties, items, "x-telo-ref": slot } = schema as Schema & { $ref?: string; properties?: Schema; "x-telo-ref"?: { use?: unknown } };
  if (slot) return slot.use === "schema" ? [] : [path];
  const named = /^telo:\/\/(\w+)\/(\w+)$/.exec($ref ?? "");
  const owner = named && (named[1] === "Self" ? module : named[1]!);
  const shape = owner && modules[owner]?.find(({ metadata }) => metadata?.name === named[2]);
  return [
    ...(shape ? slotsOf(shape.schema, owner, path) : []),
    ...Object.entries(properties ?? {}).flatMap(([key, member]) => slotsOf(member, module, [...path, key])),
    ...slotsOf(items, module, [...path, "0"]),
  ];
}

it("refuses a declaration at every slot of a saved dashboard that takes a key", () => {
  const slots = ["Dashboards", "Visualization"].flatMap((module) =>
    modules[module]!.flatMap(({ kind, metadata, schema }) => {
      const name = `${module}.${metadata?.name}`;
      if (kind !== "Telo.Definition" || !isDocumentKind(name) || name === "Dashboards.Catalog" || (schema as { required?: string[] })?.required?.includes("catalog")) return [];
      return slotsOf(schema, module).map((path) => ({ name, path }));
    }),
  );
  const missed = slots.filter(({ name, path }) => {
    const document = { kind: name, ...(path.reduceRight<unknown>((held, key) => (key === "0" ? [held] : { [key]: held }), { kind: "Acme.Own" }) as object) };
    return readCatalogKeys(document, () => ({})).issues.every(({ pointer }) => pointer !== `/${path.join("/")}`);
  });
  expect(missed).toEqual([]);
  expect(slots.length).toBeGreaterThanOrEqual(9);
});
