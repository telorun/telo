import type { ResourceContext } from "@telorun/sdk";
import { fileURLToPath } from "node:url";
import type { SqliteDb } from "./sqlite-driver-interface.js";

/** The `native:` name of the extension that ends a running statement
 *  (`interrupt-extension/sqlite_interrupt.c`). */
const INTERRUPT_EXTENSION = "sqlite-interrupt";

/**
 * Load the extension that ends a running statement; false when this host has
 * none, and the connection then opens without the ability to bound a read.
 */
export async function loadReadLimit(sqlite: SqliteDb, ctx: ResourceContext): Promise<boolean> {
  // Bun uses Apple's SQLite on macOS, which loads no extensions.
  if (process.versions.bun && process.platform === "darwin") return false;
  let file: string;
  try {
    file = fileURLToPath(await ctx.resolveNativeFile(INTERRUPT_EXTENSION));
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "ERR_NATIVE_FILE_UNAVAILABLE") {
      ctx.log.debug("SQLite reads cannot be bounded: this host has no interrupt extension", undefined, { error });
    } else {
      ctx.log.warn("SQLite reads cannot be bounded: the interrupt extension could not be fetched", undefined, { error });
    }
    return false;
  }
  try {
    sqlite.loadExtension(file);
  } catch (error) {
    ctx.log.warn("SQLite reads cannot be bounded: the interrupt extension did not load", undefined, { error });
    return false;
  }
  return true;
}

export function isInterrupted(err: unknown): boolean {
  return (err as { code?: unknown } | null | undefined)?.code === "SQLITE_INTERRUPT";
}

/**
 * Run one statement that writes nothing for at most `ms` milliseconds, blocking
 * the thread. Past the limit it fails with `SQLITE_INTERRUPT`.
 */
export function readWithin(sqlite: SqliteDb, sql: string, params: readonly unknown[], ms: number): unknown[] {
  const [setting] = sqlite.prepare("PRAGMA query_only").all([]) as { query_only: number | bigint }[];
  const alreadyReadOnly = Number(setting.query_only) === 1;
  if (!alreadyReadOnly) sqlite.exec("PRAGMA query_only = 1");
  try {
    try {
      sqlite.prepare("SELECT telo_read_limit(?)").all([Math.max(Math.ceil(ms), 1)]);
      const statement = sqlite.prepare(sql);
      if (statement.reader) return statement.all(params);
      statement.run(params);
      return [];
    } finally {
      disarm(sqlite);
    }
  } finally {
    if (!alreadyReadOnly) sqlite.exec("PRAGMA query_only = 0");
  }
}

/** Until it has run, the disarming statement can itself be interrupted. */
function disarm(sqlite: SqliteDb): void {
  for (;;) {
    try {
      sqlite.prepare("SELECT telo_read_limit(NULL)").all([]);
      return;
    } catch (error) {
      if (!isInterrupted(error)) throw error;
    }
  }
}
