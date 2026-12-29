import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setClockSource, setLocale } from "../src/browser/ambient-roots.js";
import { readParameters, writeParameters, type ParameterForm } from "../src/browser/form-parameters.js";
import { enteredRecord, enteredValues, rangeEntry } from "../src/browser/record-fields.js";
import type { JsonSchema } from "../src/browser/validation.js";

interface Row {
  name: string;
  form: string;
  address: string;
  /** Read: the record the form holds, how a period is held, and what is ignored, by place. */
  values?: Record<string, unknown>;
  held?: Record<string, unknown>;
  ignored?: Record<string, string>;
  /** Written: what is entered, and the address then. */
  enter?: Record<string, unknown>;
  written?: string;
}

const { now, timeZone, forms, rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/form-parameters.json", import.meta.url), "utf8")) as {
  now: string;
  timeZone: string;
  forms: Record<string, ParameterForm>;
  rows: Row[];
};

/** What a form starts from with nothing in the address: its model's defaults, and the preset each range starts at. */
const starting = ({ schema, fields }: ParameterForm): Record<string, unknown> =>
  Object.fromEntries(
    fields.flatMap((field): [string, unknown][] => {
      const declared = (schema.properties as Record<string, JsonSchema>)[field.property]!;
      if (field.type === "object") return [[field.property, starting({ schema: field.model!, fields: field.fields!, parameters: {} })]];
      const start = field.type === "dateRange" ? rangeEntry(field).default : declared.default;
      return start == null ? [] : [[field.property, start]];
    }),
  );

/** `ui`'s vectors of a form writing to the address: this renderer reads and writes each as they say. */
describe("conformance/form-parameters.json", () => {
  beforeEach(() => {
    setLocale({ lang: "en", timeZone });
    setClockSource(() => Date.parse(now));
  });
  afterEach(() => {
    setLocale({});
    setClockSource(() => Date.now());
  });

  it.each(rows)("$name", (row) => {
    const form = forms[row.form]!;
    const { schema, fields } = form;
    const start = starting(form);
    if (row.enter) {
      const values = { ...enteredValues(schema, fields, readParameters(form, row.address, start).record), ...enteredValues(schema, fields.filter((field) => field.property in row.enter!), row.enter) };
      expect(writeParameters(form, row.address, start, values, Object.keys(row.enter))).toBe(row.written);
      return;
    }
    const { record, ignored } = readParameters(form, row.address, start);
    expect({ values: enteredRecord(schema, fields, enteredValues(schema, fields, record)), ignored }).toEqual({ values: row.values, ignored: row.ignored ?? {} });
    expect(record).toMatchObject(row.held ?? {});
  });
});
