import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { enteredRecord, enteredValues, fieldFindings, type EnteredValues, type Field, type RepeatRow, type UnionValue } from "../src/browser/record-fields.js";

type Edit = { op: "choose" | "set"; path: (string | number)[]; value: string };

interface Row {
  name: string;
  schema: Record<string, unknown>;
  fields: Field[];
  read: Record<string, unknown>;
  edits: Edit[];
  sent?: Record<string, unknown>;
  findings?: Record<string, string>;
}

/** `ui`'s conformance rows: what a union field sends and refuses. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/union.json", import.meta.url), "utf8")) as { rows: Row[] };

/** Apply an edit at its path: a number names a repeater's row, and a union's next name is read in its chosen variant's record. */
function apply(values: EnteredValues, { op, path: [name, ...rest], value }: Edit): void {
  const held = values[name as string];
  if (rest.length === 0) {
    values[name as string] = op === "choose" ? { ...(held as UnionValue), chosen: value } : value;
  } else if (typeof rest[0] === "number") {
    apply((held as RepeatRow[])[rest[0]].values, { op, path: rest.slice(1), value });
  } else {
    const union = held as UnionValue;
    apply(union.records[union.chosen].values, { op, path: rest, value });
  }
}

describe("the union conformance rows", () => {
  it.each(rows)("$name", (row) => {
    const values = enteredValues(row.schema, row.fields, row.read);
    for (const edit of row.edits) apply(values, edit);
    const record = enteredRecord(row.schema, row.fields, values);
    if (row.findings !== undefined) expect(fieldFindings(row.schema, row.fields, record, values, (key) => key)).toEqual(row.findings);
    if (row.sent !== undefined) expect(record).toEqual(row.sent);
  });
});
