import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { writtenFailureSite } from "../src/failure-site.js";
import { Loader } from "../src/manifest-loader.js";
import { resolvedReference } from "../src/resolved-reference.js";
import type { ManifestSource } from "../src/types.js";

const SOURCE = "/app/telo.yaml";

/** Where an inline declaration drawn out of `at` of `Acme.Table/table` is
 *  written: the table's `body` in the file, `fields` in the configuration. */
async function placeOf(body: string, fields: Record<string, unknown>, at: (string | number)[]): Promise<string | undefined> {
  const text = `kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Acme.Table\nmetadata: { name: table }\n${body}\n`;
  const source: ManifestSource = {
    supports: (url) => url === SOURCE,
    read: async () => ({ text, source: SOURCE }),
    resolveRelative: (_base, relative) => relative,
  };
  const graph = await new Loader([source]).loadGraph(SOURCE);
  const table = { kind: "Acme.Table", metadata: { name: "table", source: SOURCE }, ...fields } as ResourceManifest;
  const drawn = {
    kind: "Acme.Column",
    metadata: {
      name: "drawn",
      xTeloOrigin: { parentKind: "Acme.Table", parentName: "table", pathFromParent: "", keysFromParent: at },
    },
  } as unknown as ResourceManifest;
  return writtenFailureSite(graph, drawn, undefined, () => table)?.path;
}

const column = resolvedReference("Acme.Column", "drawn");
const label = resolvedReference("Acme.Label", "table_columns_label");

describe("the written place of a declaration held in a list", () => {
  it("is its entry, whatever name the extraction gave it", async () => {
    const body = "columns: [!ref named, { kind: Acme.Column }]";
    const named = resolvedReference("Acme.Column", "named");
    expect(await placeOf(body, { columns: [named, column] }, ["columns", 1])).toBe("columns[1]");
  });

  it("is the one entry the written list can give it beside expansion constructs", async () => {
    const dropped = `columns: [!if { if: !cel "false", then: { kind: Acme.Column } }, { kind: Acme.Label }, { kind: Acme.Column }]`;
    expect(await placeOf(dropped, { columns: [label, column] }, ["columns", 1])).toBe("columns[2]");

    const between = `columns: [!if { if: !cel "true", then: a }, { kind: Acme.Column }, !if { if: !cel "true", then: b }]`;
    expect(await placeOf(between, { columns: ["a", column, "b"] }, ["columns", 1])).toBe("columns[1]");

    const repeated = `columns: [!for-each { in: !cel "self.all", as: each, emit: { kind: Acme.Label } }, { kind: Acme.Column }]`;
    expect(await placeOf(repeated, { columns: [label, label, column] }, ["columns", 2])).toBe("columns[1]");
  });

  it("is the branch that can be it, where a choice gave it", async () => {
    const body = `columns: [{ kind: Acme.Label }, !if { if: !cel "true", then: !switch { on: a, cases: { a: { kind: Acme.Column }, b: { kind: Acme.Label } } } }]`;
    expect(await placeOf(body, { columns: [label, column] }, ["columns", 1])).toBe("columns[1].then.cases.a");

    const field = `layout: !if { if: !cel "true", then: { kind: Acme.Column }, else: { kind: Acme.Label } }`;
    expect(await placeOf(field, { layout: column }, ["layout"])).toBe("layout.then");
  });

  it("is unknown where two written places could have given it", async () => {
    const either = `columns: [!if { if: !cel "true", then: { kind: Acme.Column } }, { kind: Acme.Column }, !if { if: !cel "true", then: { kind: Acme.Column } }]`;
    expect(await placeOf(either, { columns: [column, column] }, ["columns", 0])).toBeUndefined();

    const branches = `columns: [!if { if: !cel "true", then: { kind: Acme.Column, a: 1 }, else: { kind: Acme.Column, a: 2 } }]`;
    expect(await placeOf(branches, { columns: [column] }, ["columns", 0])).toBeUndefined();
  });
});
