import type { ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { modelShape } from "../src/model-schema.js";
import { ListController, ValueController } from "../src/index.js";
import { prepareElements } from "../src/prepared-elements.js";
import type { Binding } from "../src/row-binding.js";
import { valueColumn } from "../src/table-layout.js";
import { elementHost } from "./element-host.js";

const reader = { ctx: { lookupSchema: () => undefined } as unknown as ResourceContext, owner: "Ui.View 'v'" };
const record = {
  type: "object",
  properties: { title: { type: "string", title: "Heading" }, a: { type: "integer" }, b: { type: "integer" } },
};
const written = { text: "Written", context: null, lang: "und", computed: false };
const inputs = { collection: { query: { sort: [] } }, relations: {} } as never;

const values: [string, Binding][] = [
  ["a chain", { expression: "row.title", chain: { root: "row", path: ["title"] } }],
  ["a sum", { expression: "row.a + row.b" }],
  ["a literal", { value: "x" }],
];

const tableHeader = (value: Binding, header?: typeof written) =>
  valueColumn(modelShape(record, reader, "model"), reader, inputs, { value, ...(header ? { header } : {}) }).header.text;

/** The header of a list's one column, whose cells draw a value over the rows `schema` declares. */
const listHeader = async (rows: unknown, value: Binding, schema: Record<string, unknown>, header?: typeof written) => {
  const { ctx } = elementHost();
  const content = await ValueController.create({ kind: "Ui.Value", metadata: { name: "cell" }, value } as never, ctx);
  const list = await ListController.create({ kind: "Ui.List", metadata: { name: "list" }, rows, columns: [{ content, ...(header ? { header } : {}) }] } as never, ctx);
  const elements = await prepareElements(list, { at: "/content", roots: { data: schema }, where: "content" }, ctx);
  const [node] = await elements.deliver({ request: null });
  return (node!.columns as { header: { text: string } }[])[0]!.header.text;
};

describe("a column's header", () => {
  const listOf = (items: unknown) => ({ type: "object", properties: { items: { type: "array", items } } });
  const rows = { expression: "data.items", chain: { root: "data", path: ["items"] } };
  const rowOf = { expression: "row", chain: { root: "row", path: [] } };

  it.each(["table", "list"])("is never required in a %s: a chain takes its member's title, anything else is blank", async (kind) => {
    const header = async (value: Binding) => (kind === "table" ? tableHeader(value) : listHeader(rows, value, listOf(record)));
    expect(await header(values[0][1])).toBe("Heading");
    expect(await header(values[1][1])).toBe("");
    expect(await header(values[2][1])).toBe("");
  });

  it("is the shape's title for a bare row, and blank over a list of strings", async () => {
    expect(await listHeader(rows, rowOf, listOf({ ...record, title: "Record" }))).toBe("Record");
    expect(await listHeader(rows, rowOf, listOf({ type: "string" }))).toBe("");
  });

  it("is the text written, whatever the value", async () => {
    for (const [, value] of values) {
      expect(tableHeader(value, written)).toBe("Written");
      expect(await listHeader(rows, value, listOf(record), written)).toBe("Written");
    }
  });
});
