import type { ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { modelShape } from "../src/model-schema.js";
import { chainOf, mintedChain, rootsRead } from "../src/row-binding.js";
import { valueColumn } from "../src/table-layout.js";

describe("a delegated value", () => {
  it("names a chain only where the expression is a plain member chain", () => {
    expect(chainOf({ expression: "row.id", chain: { root: "row", path: ["id"] } })).toEqual({ root: "row", path: ["id"] });
    expect(chainOf({ expression: "row.a + row.b" })).toBeUndefined();
    expect(chainOf({ value: "row.id" })).toBeUndefined();
  });

  it("is minted as the kernel delivers a chain, a member that is no identifier a backtick member", () => {
    expect(mintedChain("row", ["id"])).toEqual({ expression: "row.id", chain: { root: "row", path: ["id"] } });
    expect(mintedChain("row", ["first-name", "if"])).toEqual({ expression: "row.`first-name`.`if`", chain: { root: "row", path: ["first-name", "if"] } });
  });

  it("reads the roots of every expression in a map or list, a comprehension's own name aside", () => {
    const value = { map: { a: { expression: "data.rows.map(r, r.id + form.x)" }, b: { list: [{ expression: "values.y" }, { value: 1 }] } } };
    expect([...rootsRead(value)].sort()).toEqual(["data", "form", "values"]);
  });
});

describe("a column", () => {
  const reader = { ctx: { lookupSchema: () => undefined } as unknown as ResourceContext, owner: "Ui.TableLayout 't'" };
  const model = modelShape({ type: "object", properties: { a: { type: "integer" } } }, reader, "model");
  const inputs = { collection: { query: { sort: [] } }, relations: {} } as never;

  it("whose value is no plain chain keeps the header written and is not sortable", () => {
    const column = valueColumn(model, reader, inputs, { header: { text: "A", context: null, lang: "und", computed: false }, value: { expression: "row.a + 1" } });
    expect(column.header.text).toBe("A");
    expect(column.sort).toBeUndefined();
  });
});
