import { InvokeError, hostValueOf, plainScalar } from "@telorun/sdk";

export interface CsvColumn {
  property: string;
  header: string;
}

export interface CsvWriteOptions {
  delimiter: string;
  header: boolean;
  quoting: "minimal" | "all";
  byteOrderMark: boolean;
  neutralizeFormulas: boolean;
}

export const CSV_WRITE_DEFAULTS: CsvWriteOptions = {
  delimiter: ",",
  header: true,
  quoting: "minimal",
  byteOrderMark: false,
  neutralizeFormulas: true,
};

export const ERR_CSV_COLUMN_MISSING = "ERR_CSV_COLUMN_MISSING";
export const ERR_CSV_VALUE_UNENCODABLE = "ERR_CSV_VALUE_UNENCODABLE";

/** `=`, `+`, `-`, `@`, `|`, tab, CR, LF and the full-width forms of the signs. */
const FORMULA_TRIGGER = /^[=+\-@|\t\r\n\uFF1D\uFF0B\uFF0D\uFF20\uFF5C]/;
/** One way to match any text, so a long cell that is almost a number costs its length. */
const WHOLLY_A_NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

export function normalizeColumns(columns: readonly unknown[]): CsvColumn[] {
  return columns.map((column) => {
    if (typeof column === "string") return { property: column, header: column };
    const entry = hostValueOf(column) as { property?: unknown; header?: unknown };
    return { property: String(entry.property), header: typeof entry.header === "string" ? entry.header : String(entry.property) };
  });
}

interface Cell {
  text: string;
  /** A number is written as a number: no neutralizing, whatever its sign. */
  number: boolean;
}

function cellOf(value: unknown, column: string): Cell {
  if (value === null) return { text: "", number: false };
  if (typeof value === "string") return { text: value, number: false };
  if (typeof value === "boolean") return { text: String(value), number: false };
  if (typeof value === "bigint") return { text: value.toString(), number: true };
  if (typeof value === "number") return { text: String(plainScalar(value) ?? value), number: true };
  if (value instanceof Date) return { text: value.toISOString(), number: false };
  const plain = plainScalar(value);
  if (typeof plain === "bigint") return { text: plain.toString(), number: true };
  if (typeof plain === "string") return { text: plain, number: false };
  throw new InvokeError(
    ERR_CSV_VALUE_UNENCODABLE,
    `Column "${column}" holds ${Array.isArray(value) ? "a list" : "a map or object"}, which a CSV cell cannot carry; write a scalar.`,
    { column },
  );
}

function field(cell: Cell, options: CsvWriteOptions, soleColumn: boolean): string {
  let text = cell.text;
  let mustQuote = options.quoting === "all";
  if (options.neutralizeFormulas && !cell.number && FORMULA_TRIGGER.test(text) && !WHOLLY_A_NUMBER.test(text)) {
    text = `'${text}`;
    mustQuote = true;
  }
  if (
    mustQuote ||
    text.includes(options.delimiter) ||
    text.includes('"') ||
    text.includes("\n") ||
    text.includes("\r") ||
    (soleColumn && text === "")
  ) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function line(cells: Cell[], options: CsvWriteOptions): string {
  return cells.map((cell) => field(cell, options, cells.length === 1)).join(options.delimiter) + "\r\n";
}

/** The header line, empty when the options write none. */
export function headerLine(columns: readonly CsvColumn[], options: CsvWriteOptions): string {
  if (!options.header) return "";
  return line(columns.map((c) => ({ text: c.header, number: false })), options);
}

/** One record as one line. A listed property the record lacks fails; `null` is an empty cell. */
export function recordLine(record: unknown, columns: readonly CsvColumn[], options: CsvWriteOptions): string {
  const row = hostValueOf(record);
  const isRecord = typeof row === "object" && row !== null && !Array.isArray(row);
  const cells = columns.map((column) => {
    const value = isRecord && Object.prototype.hasOwnProperty.call(row, column.property)
      ? (row as Record<string, unknown>)[column.property]
      : undefined;
    if (value === undefined) {
      throw new InvokeError(
        ERR_CSV_COLUMN_MISSING,
        isRecord
          ? `A record lacks the property "${column.property}" that a column lists.`
          : `A record is not a map, so it lacks the property "${column.property}" that a column lists.`,
        { column: column.property },
      );
    }
    return cellOf(value, column.property);
  });
  return line(cells, options);
}
