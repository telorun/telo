export interface SqliteStatement {
  readonly reader: boolean;
  all(params: ReadonlyArray<unknown>): unknown[];
  run(params: ReadonlyArray<unknown>): {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  };
  iterate(params: ReadonlyArray<unknown>): IterableIterator<unknown>;
}

export interface SqliteDb {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  /** How long the engine itself waits on another connection's lock, blocking the thread. */
  busyTimeout(ms: number): void;
  /** Register a scalar function, the same answer for the same arguments; what it throws fails the statement. */
  defineFunction(name: string, body: (...values: any[]) => string | number | null): void;
  /** Load a SQLite extension from an absolute path. */
  loadExtension(file: string): void;
  close(): void;
}
