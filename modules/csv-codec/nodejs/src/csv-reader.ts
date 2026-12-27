import { InvokeError } from "@telorun/sdk";

export const ERR_CSV_MALFORMED = "ERR_CSV_MALFORMED";
export const ERR_CSV_HEADER_INVALID = "ERR_CSV_HEADER_INVALID";
export const ERR_CSV_RECORD_TOO_LARGE = "ERR_CSV_RECORD_TOO_LARGE";

export const DEFAULT_MAX_RECORD_BYTES = 1024 * 1024;

export interface CsvRow {
  fields: string[];
  /** 1-based line the record starts on. */
  line: number;
}

export function malformed(line: number, reason: string): InvokeError {
  return new InvokeError(ERR_CSV_MALFORMED, `Malformed CSV at line ${line}: ${reason}.`, { line, reason });
}

function utf8Length(unit: number): number {
  if (unit < 0x80) return 1;
  if (unit < 0x800) return 2;
  // A surrogate half is two bytes of its pair's four; anything else is three.
  return unit >= 0xd800 && unit <= 0xdfff ? 2 : 3;
}

/**
 * Incremental RFC 4180 reader over text. `feed` takes any slice of the text —
 * a quote pair or a CRLF may be split across calls — and returns the records
 * completed so far; `finish` ends the text. Blank lines are skipped, a lone CR
 * ends a record like LF, and a leading byte order mark is dropped.
 */
export class CsvReader {
  private fields: string[] = [];
  private field = "";
  private inQuotes = false;
  private quoteSeen = false;
  private afterQuote = false;
  private fieldQuoted = false;
  private crPending = false;
  private line = 1;
  private recordLine = 1;
  private recordBytes = 0;
  private started = false;

  constructor(
    private readonly delimiter: string,
    private readonly maxRecordBytes: number,
  ) {}

  /** The line the reader is on, for a failure outside the records. */
  get currentLine(): number {
    return this.line;
  }

  feed(text: string): CsvRow[] {
    const rows: CsvRow[] = [];
    let at = 0;
    if (!this.started && text.length > 0) {
      this.started = true;
      if (text.charCodeAt(0) === 0xfeff) at = 1;
    }
    for (; at < text.length; at++) this.step(text[at]!, rows);
    return rows;
  }

  finish(): CsvRow[] {
    const rows: CsvRow[] = [];
    if (this.inQuotes && !this.quoteSeen) throw malformed(this.recordLine, "unterminated quoted field");
    this.inQuotes = false;
    this.quoteSeen = false;
    this.endRecord(rows);
    return rows;
  }

  private pending(): boolean {
    return this.fields.length > 0 || this.field !== "" || this.fieldQuoted;
  }

  private step(c: string, rows: CsvRow[]): void {
    if (this.crPending) {
      this.crPending = false;
      if (c === "\n") return;
    }
    if (!this.pending() && !this.inQuotes && c !== "\n" && c !== "\r") this.recordLine = this.line;
    this.recordBytes += utf8Length(c.charCodeAt(0));
    if (this.recordBytes > this.maxRecordBytes) {
      throw new InvokeError(
        ERR_CSV_RECORD_TOO_LARGE,
        `The record starting at line ${this.recordLine} is over ${this.maxRecordBytes} bytes.`,
        { line: this.recordLine, maxRecordBytes: this.maxRecordBytes },
      );
    }
    if (this.inQuotes) {
      if (this.quoteSeen) {
        if (c === '"') {
          this.field += '"';
          this.quoteSeen = false;
          return;
        }
        this.inQuotes = false;
        this.quoteSeen = false;
        this.afterQuote = true;
      } else {
        if (c === '"') {
          this.quoteSeen = true;
          return;
        }
        if (c === "\n") this.line++;
        this.field += c;
        return;
      }
    }
    if (c === this.delimiter) {
      this.endField();
    } else if (c === "\n" || c === "\r") {
      this.endRecord(rows);
      this.line++;
      this.crPending = c === "\r";
    } else if (c === '"') {
      if (this.field !== "" || this.fieldQuoted) {
        throw malformed(this.line, this.afterQuote ? "text after a closing quote" : "quote inside an unquoted field");
      }
      this.inQuotes = true;
      this.fieldQuoted = true;
    } else {
      if (this.afterQuote) throw malformed(this.line, "text after a closing quote");
      this.field += c;
    }
  }

  private endField(): void {
    this.fields.push(this.field);
    this.field = "";
    this.fieldQuoted = false;
    this.afterQuote = false;
  }

  private endRecord(rows: CsvRow[]): void {
    this.recordBytes = 0;
    if (!this.pending()) return;
    this.endField();
    rows.push({ fields: this.fields, line: this.recordLine });
    this.fields = [];
  }
}

/**
 * Turns rows into name-keyed records. Without `columns` the first row names
 * them; with them every row is data.
 */
export class CsvRecordAssembler {
  private names: string[] | undefined;

  constructor(columns?: readonly string[]) {
    this.names = columns ? [...columns] : undefined;
  }

  /** The record a row makes, or `undefined` for the header row. */
  accept(row: CsvRow): Record<string, string> | undefined {
    if (this.names === undefined) {
      const seen = new Set<string>();
      for (const name of row.fields) {
        if (name === "" || seen.has(name)) {
          throw new InvokeError(
            ERR_CSV_HEADER_INVALID,
            `The first record (line ${row.line}) holds ${name === "" ? "an empty name" : `the name "${name}" twice`}.`,
            { line: row.line, name },
          );
        }
        seen.add(name);
      }
      this.names = row.fields;
      return undefined;
    }
    if (row.fields.length !== this.names.length) {
      throw malformed(row.line, `expected ${this.names.length} fields, got ${row.fields.length}`);
    }
    return Object.fromEntries(this.names.map((name, at) => [name, row.fields[at]!]));
  }
}
