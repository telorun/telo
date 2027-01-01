import { InvokeError, isInvokeError } from "@telorun/sdk";
import type { SqlNames } from "./sql-names.js";

/** The schema version this module writes. Version 0 is any state before a version is recorded: no tables, or the tables with no version row. */
export const SCHEMA_VERSION = 6;

export const ERR_CONVERSATION_SCHEMA_NEWER = "ERR_CONVERSATION_SCHEMA_NEWER";
export const ERR_CONVERSATION_SCHEMA_OUTDATED = "ERR_CONVERSATION_SCHEMA_OUTDATED";

interface Migration {
  /** The version the migration leaves the tables at. */
  readonly to: number;
  readonly statements: (n: SqlNames) => string[];
}

/** Version 1 is idempotent, so it also adopts tables present before a version was
 *  recorded. Every step runs in the one transaction that records the version. */
const MIGRATIONS: readonly Migration[] = [
  {
    to: 1,
    statements: (n) => [
      `CREATE TABLE IF NOT EXISTS ${n.conversations} (
         id TEXT PRIMARY KEY,
         title TEXT,
         archived INTEGER NOT NULL DEFAULT 0,
         turn TEXT,
         version BIGINT NOT NULL,
         next_sequence BIGINT NOT NULL,
         created_at BIGINT NOT NULL,
         updated_at BIGINT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS ${n.conversationsRecentIndex} ON ${n.conversations} (archived, updated_at, id)`,
      `CREATE TABLE IF NOT EXISTS ${n.entries} (
         id TEXT PRIMARY KEY,
         conversation_id TEXT NOT NULL,
         parent_id TEXT NOT NULL,
         seq BIGINT NOT NULL,
         depth BIGINT NOT NULL,
         turn TEXT NOT NULL,
         message TEXT NOT NULL,
         created_at BIGINT NOT NULL
       )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS ${n.entriesSequenceIndex} ON ${n.entries} (conversation_id, seq)`,
      `CREATE INDEX IF NOT EXISTS ${n.entriesBranchIndex} ON ${n.entries} (conversation_id, parent_id, seq)`,
      `CREATE TABLE IF NOT EXISTS ${n.approvals} (
         conversation_id TEXT NOT NULL,
         approval_id TEXT NOT NULL,
         entry_id TEXT NOT NULL,
         tool_call_id TEXT NOT NULL,
         requested_at BIGINT NOT NULL,
         decided_at BIGINT,
         approved INTEGER,
         reason TEXT,
         decided_turn TEXT,
         PRIMARY KEY (conversation_id, approval_id)
       )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS ${n.approvalsCallIndex} ON ${n.approvals} (conversation_id, entry_id, tool_call_id)`,
    ],
  },
  {
    to: 2,
    statements: (n) => [`CREATE INDEX IF NOT EXISTS ${n.conversationsUpdatedIndex} ON ${n.conversations} (updated_at, id)`],
  },
  {
    to: 3,
    statements: (n) => [
      `CREATE TABLE IF NOT EXISTS ${n.attachments} (
         id TEXT PRIMARY KEY,
         conversation_id TEXT,
         name TEXT,
         created_at BIGINT NOT NULL,
         bound_at BIGINT,
         released_at BIGINT
       )`,
      `CREATE INDEX IF NOT EXISTS ${n.attachmentsHolderIndex} ON ${n.attachments} (conversation_id, released_at, created_at)`,
      `CREATE INDEX IF NOT EXISTS ${n.attachmentsReleasedIndex} ON ${n.attachments} (released_at)`,
    ],
  },
  {
    to: 4,
    statements: (n) => [
      `CREATE TABLE IF NOT EXISTS ${n.tasks} (
         task_key TEXT PRIMARY KEY,
         id TEXT NOT NULL,
         conversation_id TEXT NOT NULL,
         entry_id TEXT NOT NULL,
         tool_call_id TEXT NOT NULL,
         name TEXT NOT NULL,
         turn TEXT NOT NULL,
         state TEXT NOT NULL,
         content TEXT,
         started_at BIGINT NOT NULL,
         ended_at BIGINT,
         told_entry_id TEXT
       )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS ${n.tasksIdIndex} ON ${n.tasks} (id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS ${n.tasksCallIndex} ON ${n.tasks} (conversation_id, entry_id, tool_call_id)`,
      `CREATE INDEX IF NOT EXISTS ${n.tasksUntoldIndex} ON ${n.tasks} (conversation_id, told_entry_id, started_at)`,
    ],
  },
  {
    // A null `owner_subject` is a conversation without an owner, which every one
    // stored before this version is.
    to: 5,
    statements: (n) => [
      `ALTER TABLE ${n.conversations} ADD COLUMN owner_issuer TEXT`,
      `ALTER TABLE ${n.conversations} ADD COLUMN owner_subject TEXT`,
      `CREATE INDEX IF NOT EXISTS ${n.conversationsOwnerIndex} ON ${n.conversations} (owner_subject, owner_issuer, updated_at, id)`,
    ],
  },
  {
    to: 6,
    statements: (n) => [
      `CREATE TABLE IF NOT EXISTS ${n.subagentRuns} (
         run_key TEXT PRIMARY KEY,
         id TEXT NOT NULL,
         conversation_id TEXT NOT NULL,
         entry_id TEXT NOT NULL,
         tool_call_id TEXT NOT NULL,
         name TEXT NOT NULL,
         parent_run_id TEXT,
         created_at BIGINT NOT NULL
       )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS ${n.subagentRunsIdIndex} ON ${n.subagentRuns} (id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS ${n.subagentRunsCallIndex} ON ${n.subagentRuns} (conversation_id, entry_id, tool_call_id)`,
      `CREATE TABLE IF NOT EXISTS ${n.subagentEntries} (
         id TEXT PRIMARY KEY,
         conversation_id TEXT NOT NULL,
         run_id TEXT NOT NULL,
         seq BIGINT NOT NULL,
         depth BIGINT NOT NULL,
         turn TEXT NOT NULL,
         message TEXT NOT NULL,
         created_at BIGINT NOT NULL
       )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS ${n.subagentEntriesPlaceIndex} ON ${n.subagentEntries} (run_id, depth)`,
      `CREATE INDEX IF NOT EXISTS ${n.subagentEntriesConversationIndex} ON ${n.subagentEntries} (conversation_id)`,
    ],
  },
];

export interface SchemaExecutor {
  query(sql: string, params?: unknown[]): Promise<Array<Record<string, unknown>>>;
  inTransaction<T>(body: (exec: SchemaExecutor) => Promise<T>): Promise<T>;
}

async function recordedVersion(exec: SchemaExecutor, n: SqlNames): Promise<number> {
  const rows = await exec.query(`SELECT version FROM ${n.schema} WHERE id = 1`);
  return rows.length === 0 ? 0 : Number(rows[0]!.version);
}

function newer(describe: string, recorded: number): InvokeError {
  return new InvokeError(
    ERR_CONVERSATION_SCHEMA_NEWER,
    `${describe}: the tables record schema version ${recorded}, newer than the ${SCHEMA_VERSION} this module reads. Upgrade the module; the tables are untouched.`,
  );
}

/**
 * Brings the tables to {@link SCHEMA_VERSION}: creates and upgrades them in
 * place when `create`, otherwise only verifies the recorded version. A newer
 * recorded version is refused either way.
 */
export async function ensureSchema(
  exec: SchemaExecutor,
  n: SqlNames,
  create: boolean,
  describe: string,
): Promise<void> {
  if (!create) {
    const recorded = await recordedVersion(exec, n);
    if (recorded > SCHEMA_VERSION) throw newer(describe, recorded);
    if (recorded < SCHEMA_VERSION) {
      throw new InvokeError(
        ERR_CONVERSATION_SCHEMA_OUTDATED,
        `${describe}: the tables record schema version ${recorded}, not ${SCHEMA_VERSION}, and 'createTables' is false so nothing upgrades them. Migrate them or set 'createTables' to true.`,
      );
    }
    return;
  }
  // Two instances starting together may collide on the DDL (PostgreSQL refuses a
  // concurrent `CREATE … IF NOT EXISTS` of one name, and a column added twice):
  // the loser rolls back and runs the pass again, now from the version the winner
  // recorded. Its own failure is not retried.
  try {
    await createAndMigrate(exec, n, describe);
  } catch (err) {
    if (isInvokeError(err)) throw err;
    await createAndMigrate(exec, n, describe);
  }
}

async function createAndMigrate(exec: SchemaExecutor, n: SqlNames, describe: string): Promise<void> {
  await exec.query(
    `CREATE TABLE IF NOT EXISTS ${n.schema} (id INTEGER PRIMARY KEY, version INTEGER NOT NULL)`,
  );
  await exec.inTransaction(async (tx) => {
    const recorded = await recordedVersion(tx, n);
    if (recorded > SCHEMA_VERSION) throw newer(describe, recorded);
    if (recorded === SCHEMA_VERSION) return;
    for (const migration of MIGRATIONS.filter((m) => m.to > recorded)) {
      for (const statement of migration.statements(n)) await tx.query(statement);
    }
    await tx.query(`DELETE FROM ${n.schema} WHERE id = 1`);
    await tx.query(`INSERT INTO ${n.schema} (id, version) VALUES (1, ${SCHEMA_VERSION})`);
  });
}
