import type { FunctionController, ResourceManifest } from "@telorun/sdk";
import { CsvReader, CsvRecordAssembler, DEFAULT_MAX_RECORD_BYTES } from "./csv-reader.js";
import { CSV_WRITE_DEFAULTS, headerLine, normalizeColumns, recordLine } from "./csv-writer.js";

/** `rows` as CSV text with the default dialect: a header, CRLF lines, formulas neutralized. */
export const Format: FunctionController<ResourceManifest, { rows: unknown[]; columns: unknown[] }, string> = {
  create() {
    return {
      call({ rows, columns }) {
        const listed = normalizeColumns(columns);
        let out = headerLine(listed, CSV_WRITE_DEFAULTS);
        for (const row of rows) out += recordLine(row, listed, CSV_WRITE_DEFAULTS);
        return out;
      },
    };
  },
};

/** CSV text whose first record names the columns, as one record per later line. */
export const Parse: FunctionController<ResourceManifest, { text: string }, Array<Record<string, string>>> = {
  create() {
    return {
      call({ text }) {
        const reader = new CsvReader(",", DEFAULT_MAX_RECORD_BYTES);
        const assembler = new CsvRecordAssembler();
        const out: Array<Record<string, string>> = [];
        for (const row of [...reader.feed(text), ...reader.finish()]) {
          const record = assembler.accept(row);
          if (record !== undefined) out.push(record);
        }
        return out;
      },
    };
  },
};
