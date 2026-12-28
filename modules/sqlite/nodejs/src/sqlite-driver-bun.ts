import { toSqliteBindings } from "./sqlite-bound-parameters.js";
import type { SqliteDb } from "./sqlite-driver-interface.js";

// Computed, so the bundler leaves the import to the runtime: only Bun resolves
// `bun:sqlite`, and Node never reaches this call.
const BUN_SQLITE: string = "bun:sqlite";

export async function openDatabase(file: string): Promise<SqliteDb> {
  const { Database } = (await import(BUN_SQLITE)) as typeof import("bun:sqlite");
  const db = new Database(file);
  // Zero, as in the Node driver, and stated because the two drivers' defaults differ.
  db.exec("PRAGMA busy_timeout = 0");
  // Off by default under bun:sqlite; see the Node driver.
  db.exec("PRAGMA foreign_keys = ON");

  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      return {
        // A statement is a reader iff it yields a result set. bun:sqlite has no
        // `reader` flag (better-sqlite3 does), so derive it from the output
        // columns: SELECT and `... RETURNING` expose column names, plain
        // INSERT/UPDATE/DELETE expose none. Kysely routes readers through
        // `all()` and everything else through `run()` — getting this wrong sent
        // every mutation down the `all()` path, so `numAffectedRows` was never
        // reported (rowCount always 0).
        reader: stmt.columnNames.length > 0,
        all(params: ReadonlyArray<unknown>) {
          return stmt.all(...(toSqliteBindings(params) as any[]));
        },
        run(params: ReadonlyArray<unknown>) {
          const result = stmt.run(...(toSqliteBindings(params) as any[]));
          return {
            changes: result.changes,
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        iterate(params: ReadonlyArray<unknown>) {
          return stmt.iterate(...(toSqliteBindings(params) as any[])) as IterableIterator<unknown>;
        },
      };
    },
    exec(sql: string) {
      db.exec(sql);
    },
    busyTimeout(ms: number) {
      db.exec(`PRAGMA busy_timeout = ${ms}`);
    },
    defineFunction(name, body) {
      db.function(name, { deterministic: true }, body);
    },
    loadExtension(file: string) {
      db.loadExtension(file);
    },
    close() {
      db.close();
    },
  };
}
