import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { enteredRecord, enteredValues, fieldFindings, newRow, type Field, type RepeatRow } from "../src/browser/record-fields.js";

type Edit =
  | { op: "add"; key?: string; set?: Record<string, string> }
  | { op: "remove"; at: number }
  | { op: "move"; at: number; by: -1 | 1 }
  | { op: "set"; at: number; property: string; value: string }
  | { op: "key"; at: number; key: string };

interface Row {
  name: string;
  property: string;
  schema: Record<string, unknown>;
  field: Pick<Field, "keyed" | "model" | "fields">;
  read: unknown;
  edits: Edit[];
  sent?: Record<string, unknown>;
  findings?: Record<string, string>;
}

/** `ui`'s conformance rows: what a repeater field sends and refuses. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/repeater.json", import.meta.url), "utf8")) as { rows: Row[] };

describe("the repeater conformance rows", () => {
  it.each(rows)("$name", (row) => {
    const schema = { type: "object", properties: { [row.property]: row.schema } };
    const field: Field = { type: "repeater", property: row.property, label: { message: [row.property], lang: "und" }, ...row.field };
    const values = enteredValues(schema, [field], { [row.property]: row.read });
    const held = () => values[row.property] as RepeatRow[];
    for (const edit of row.edits) {
      if (edit.op === "add") {
        const added = newRow(field);
        added.key = edit.key ?? "";
        Object.assign(added.values, edit.set);
        values[row.property] = [...held(), added];
      } else if (edit.op === "remove") values[row.property] = held().filter((_, at) => at !== edit.at);
      else if (edit.op === "move") {
        const next = [...held()];
        [next[edit.at], next[edit.at + edit.by]] = [next[edit.at + edit.by], next[edit.at]];
        values[row.property] = next;
      } else if (edit.op === "set") held()[edit.at].values[edit.property] = edit.value;
      else held()[edit.at].key = edit.key;
    }
    const record = enteredRecord(schema, [field], values);
    const findings = fieldFindings(schema, [field], record, values, (key) => key);
    expect(findings).toEqual(row.findings ?? {});
    if (row.sent === undefined) return;
    // Members of a record are unordered; the rows of a list and the keys of a map are in order.
    const order = (sent: Record<string, unknown>) => Object.entries(sent).map(([property, each]) => (Array.isArray(each) ? each.length : each !== null && typeof each === "object" ? Object.keys(each) : each));
    expect([record, order(record)]).toEqual([row.sent, order(row.sent)]);
  });
});
