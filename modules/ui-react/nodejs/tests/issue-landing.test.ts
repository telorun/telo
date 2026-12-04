import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { refusalOf, type Field } from "../src/browser/record-fields.js";

type Row = { name: string; fields: Field[]; pointer: string; at: string | null };

/** `ui`'s conformance rows: where an issue of a 400 problem lands on a form's fields. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/issue-landing.json", import.meta.url), "utf8")) as { rows: Row[] };

describe("the issue-landing conformance rows", () => {
  for (const row of rows) {
    it(row.name, () => {
      const body = { type: "about:blank", title: "Bad Request", status: 400, code: "ERR_INPUT_INVALID", data: { issues: [{ pointer: row.pointer, keyword: "required", params: {} }] } };
      const { byField, other } = refusalOf(body, row.fields, (key) => key);
      expect(row.at === null ? { byField: {}, otherLanded: other.length } : { byField: { [row.at]: "required" }, otherLanded: 0 }).toEqual({ byField, otherLanded: other.length });
    });
  }
});
