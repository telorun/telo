import type { InvokeContext, ZoneEntry } from "@telorun/sdk";
import { SqlFragments, type SqlConnection } from "@telorun/sql";

/** Rows one insert writes. */
export const INSERT_CHUNK = 100;
export const ID_CHUNK = 400;

export function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

/** Statements run on one open transaction of one connection. */
export class StatementRunner {
  constructor(
    private readonly connection: SqlConnection,
    private readonly zone: ZoneEntry,
  ) {}

  run<T = Record<string, unknown>>(statement: SqlFragments, ctx?: InvokeContext) {
    return this.connection.executeTemplate<T>(statement.fragments, statement.boundValues, this.zone, ctx);
  }
}

export interface WriteRule {
  /** `replace`: a row of the key is overwritten; `keep`: it is left as it is. */
  onConflict: "replace" | "keep";
  /** Columns a replacing write leaves as they are when it gives none. */
  keepWhenNull?: readonly string[];
}

/** A table written whole rows at a time, keyed by one column. */
export class RowWriter {
  constructor(
    private readonly table: string,
    /** Raw column names in the order each row's values come in. */
    private readonly columns: readonly string[],
    private readonly key: string,
    private readonly quote: (name: string) => string,
    private readonly rule: WriteRule,
  ) {}

  async write<R>(runner: StatementRunner, records: readonly R[], idOf: (record: R) => string, valuesOf: (record: R) => unknown[]) {
    // One row per key in a statement: the last write of a key is the one that stands.
    const last = new Map<string, R>();
    for (const record of records) last.set(idOf(record), record);
    const names = this.columns.map((column) => this.quote(column));
    const existing = this.quote("existing");
    const keep = new Set(this.rule.keepWhenNull ?? []);
    const update = this.columns
      .filter((column) => column !== this.key)
      .map((column) => {
        const target = this.quote(column);
        return keep.has(column) ? `${target} = COALESCE(excluded.${target}, ${existing}.${target})` : `${target} = excluded.${target}`;
      })
      .join(", ");
    for (const chunk of chunked([...last.values()], INSERT_CHUNK)) {
      const replacing = this.rule.onConflict === "replace";
      const statement = new SqlFragments().text(`INSERT INTO ${this.table}${replacing ? ` AS ${existing}` : ""} (${names.join(", ")}) VALUES `);
      chunk.forEach((record, index) => {
        if (index > 0) statement.text(", ");
        statement.text("(").valueList(valuesOf(record), ", ").text(")");
      });
      statement.text(` ON CONFLICT (${this.quote(this.key)}) ${replacing ? `DO UPDATE SET ${update}` : "DO NOTHING"}`);
      await runner.run(statement);
    }
  }
}
