import {
  attachmentNotFound,
  conflict,
  conversationNotFound,
  cursorInvalid,
  entryNotFound,
  subagentRunNotFound,
  taskNotFound,
  toolCallNotFound,
  type AdmitRequest,
  type AppendRequest,
  type AppendSubagentEntryRequest,
  type ApprovalRecord,
  type AttachmentRecord,
  type ConversationHeader,
  type ConversationOwner,
  type ConversationStore,
  type CreateRequest,
  type CreateTaskRequest,
  type EntriesRequest,
  type EntryRow,
  type ExpireAttachmentsRequest,
  type ListRequest,
  type Page,
  type ReadTaskRequest,
  type RecordApprovalRequest,
  type RegisterAttachmentRequest,
  type SettleTaskRequest,
  type Siblings,
  type StoredEntry,
  type SubagentEntriesRequest,
  type SubagentEntryRow,
  type SubagentRun,
  type TaskRecord,
  type TransferRequest,
  type UpdateRequest,
} from "@telorun/ai-conversation";
import {
  celTimestampFromMillis,
  decodeJsonValue,
  encodeJsonValue,
  timestampMillis,
  timestampNanos,
  type CelTimestamp,
  type ResourceContext,
  type ResourceInstance,
  type ZoneEntry,
} from "@telorun/sdk";
import { newInternalId } from "./internal-id.js";
import { decodeCursor, encodeCursor } from "./sql-cursor.js";
import { namesOf, validatePrefix, type SqlNames } from "./sql-names.js";
import { ensureSchema, type SchemaExecutor } from "./sql-schema.js";
import { Statement } from "./sql-statement.js";

/** The slice of `Sql.Connection` this store uses, declared structurally: the module ships a bundled controller. */
interface SqlConnection {
  readonly dialect: {
    readonly placeholderStyle: "numbered" | "qmark";
    quoteIdentifier(name: string): string;
  };
  execute<T>(
    sql: string,
    params?: unknown[],
    zone?: ZoneEntry,
  ): Promise<{ rows: T[]; numAffectedRows?: unknown }>;
  runInTransaction<T>(body: (bind: (entry: ZoneEntry) => void) => Promise<T>): Promise<T>;
}

interface StoreResource {
  metadata: { name: string; module?: string };
  connection?: unknown;
  tablePrefix?: string;
  createTables?: boolean;
}

type Row = Record<string, unknown>;
type Query = (statement: Statement) => Promise<Row[]>;

const ROOT = "";

function isSqlConnection(value: unknown): value is SqlConnection {
  const c = value as Partial<SqlConnection> | undefined;
  return typeof c?.execute === "function" && typeof c.runInTransaction === "function";
}

/** Drivers return BIGINT as a number, a bigint or a numeric string. */
function int(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function stamp(value: unknown): CelTimestamp {
  return celTimestampFromMillis(int(value)) as CelTimestamp;
}

function millisOf(value: CelTimestamp): number {
  return Number(timestampNanos(value) / 1_000_000n);
}

function parentOf(value: unknown): string | null {
  return value === ROOT ? null : (value as string);
}

/** Appends the predicate selecting one owner's rows, or the unowned ones. A null
 *  is compared with `IS NULL`: `= NULL` matches nothing. */
function ownedBy(s: Statement, owner: ConversationOwner | null): void {
  if (owner === null) {
    // Both columns, so SQLite reads the owner index in listing order.
    s.sql("owner_subject IS NULL AND owner_issuer IS NULL");
    return;
  }
  s.sql("owner_subject = ").value(owner.subject);
  if (owner.issuer === null) s.sql(" AND owner_issuer IS NULL");
  else s.sql(" AND owner_issuer = ").value(owner.issuer);
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => "\\" + c);
}

/**
 * SQL-backed conversation store.
 *
 * An attachment row is bound in the transaction of the write that first makes
 * the conversation refer to it (an admission, an append, a task's settlement, a
 * registration fenced on a turn), released by the conversation's deletion or by expiry, and
 * forgotten once released.
 *
 * A subagent's run and its entries live in their own two tables, so no read of
 * the transcript can reach them.
 *
 * Appends, approvals and task creations run in a transaction whose first statement is a guarded
 * `UPDATE` of the conversation's header row: it fences on the current turn, takes
 * the row lock that serialises writers, and (for an append) hands out the next
 * append sequence. A branch page is one recursive statement walking parent links
 * from the resume point, so its cost is bounded by `limit` whatever the
 * conversation's size; sibling facts come from the (conversation, parent,
 * sequence) index.
 */
class SqlConversationStore implements ResourceInstance, ConversationStore {
  private readonly describe: string;
  private readonly prefix: string;
  private connection: SqlConnection | undefined;
  private names: (SqlNames & { raw: Record<string, string> }) | undefined;

  constructor(
    private readonly resource: StoreResource,
    private readonly ctx: ResourceContext,
  ) {
    this.describe = `AiConversationSql.Store "${resource.metadata.name}"`;
    this.prefix = validatePrefix(resource.tablePrefix ?? "ai_conversation_", this.describe);
  }

  private nowMs(): number {
    return timestampMillis(this.ctx.now());
  }

  private conn(): SqlConnection {
    this.connection ??= this.ctx.resolveRef(
      this.resource.connection,
      isSqlConnection,
      () => `${this.describe}: 'connection'`,
      "Sql.Connection",
    );
    return this.connection;
  }

  private n(): SqlNames {
    this.names ??= namesOf(this.prefix, (name) => this.conn().dialect.quoteIdentifier(name));
    return this.names;
  }

  private statement(): Statement {
    return new Statement(this.conn().dialect.placeholderStyle === "numbered");
  }

  private query: Query = async (s) => (await this.conn().execute<Row>(s.toString(), s.params)).rows;

  /** Runs `body` in one transaction, its statements bound to a private zone entry. */
  private transaction<T>(body: (query: Query) => Promise<T>): Promise<T> {
    const conn = this.conn();
    const entry: ZoneEntry = { kind: this.ctx.self.ref.kind, provider: this.ctx.self };
    return conn.runInTransaction((bind) => {
      bind(entry);
      return body(async (s) => (await conn.execute<Row>(s.toString(), s.params, entry)).rows);
    });
  }

  async init(): Promise<void> {
    const conn = this.conn();
    const entry: ZoneEntry = { kind: this.ctx.self.ref.kind, provider: this.ctx.self };
    const direct: SchemaExecutor = {
      query: async (sql, params) => (await conn.execute<Row>(sql, params)).rows,
      inTransaction: (body) =>
        conn.runInTransaction((bind) => {
          bind(entry);
          const inside: SchemaExecutor = {
            query: async (sql, params) => (await conn.execute<Row>(sql, params, entry)).rows,
            inTransaction: (inner) => inner(inside),
          };
          return body(inside);
        }),
    };
    await ensureSchema(direct, this.n(), this.resource.createTables !== false, this.describe);
  }

  async provide(): Promise<SqlConversationStore> {
    return this;
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  // --- headers -----------------------------------------------------------

  private static readonly HEADER_COLUMNS =
    "id, owner_issuer, owner_subject, title, archived, turn, version, created_at, updated_at";

  private header(row: Row): ConversationHeader {
    return {
      id: row.id as string,
      owner:
        row.owner_subject === null || row.owner_subject === undefined
          ? null
          : { issuer: (row.owner_issuer as string | null) ?? null, subject: row.owner_subject as string },
      title: (row.title as string | null) ?? null,
      archived: int(row.archived) !== 0,
      turn: (row.turn as string | null) ?? null,
      version: int(row.version),
      createdAt: stamp(row.created_at),
      updatedAt: stamp(row.updated_at),
    };
  }

  async create(request: CreateRequest): Promise<ConversationHeader> {
    const now = this.nowMs();
    const s = this.statement();
    s.sql(`INSERT INTO ${this.n().conversations} (id, owner_issuer, owner_subject, title, archived, turn, version, next_sequence, created_at, updated_at) VALUES (`)
      .value(request.id)
      .sql(", ")
      .value(request.owner?.issuer ?? null)
      .sql(", ")
      .value(request.owner?.subject ?? null)
      .sql(", ")
      .value(request.title ?? null)
      .sql(", 0, NULL, 1, 0, ")
      .value(now)
      .sql(", ")
      .value(now)
      .sql(`) ON CONFLICT (id) DO NOTHING RETURNING ${SqlConversationStore.HEADER_COLUMNS}`);
    const [row] = await this.query(s);
    // A caller-minted id that already exists answers its header unchanged.
    return row ? this.header(row) : this.read(request.id);
  }

  async read(conversation: string): Promise<ConversationHeader> {
    return this.header(await this.headerRow(this.query, conversation));
  }

  private async headerRow(query: Query, conversation: string): Promise<Row> {
    const s = this.statement()
      .sql(`SELECT ${SqlConversationStore.HEADER_COLUMNS} FROM ${this.n().conversations} WHERE id = `)
      .value(conversation);
    const [row] = await query(s);
    if (!row) throw conversationNotFound(conversation);
    return row;
  }

  async update(request: UpdateRequest): Promise<ConversationHeader> {
    const s = this.statement().sql(`UPDATE ${this.n().conversations} SET version = version + 1, updated_at = `).value(this.nowMs());
    if (request.title !== undefined) s.sql(", title = ").value(request.title);
    if (request.archived !== undefined) s.sql(", archived = ").value(request.archived ? 1 : 0);
    s.sql(" WHERE id = ").value(request.conversation).sql(" AND version = ").value(request.version);
    s.sql(` RETURNING ${SqlConversationStore.HEADER_COLUMNS}`);
    const [row] = await this.query(s);
    if (row) return this.header(row);
    throw await this.versionConflict(this.query, request.conversation, request.version);
  }

  async transfer(request: TransferRequest): Promise<{ count: number }> {
    // The version moves so a rename or an admission read under the old owner
    // conflicts; `turn` does not, so a turn being written goes on.
    const s = this.statement()
      .sql(`UPDATE ${this.n().conversations} SET version = version + 1, owner_issuer = `)
      .value(request.to.issuer)
      .sql(", owner_subject = ")
      .value(request.to.subject)
      .sql(" WHERE ");
    ownedBy(s, request.from);
    s.sql(" RETURNING id");
    return { count: (await this.query(s)).length };
  }

  private async versionConflict(query: Query, conversation: string, version: number): Promise<Error> {
    const current = await this.headerRow(query, conversation);
    return conflict(
      `Conversation '${conversation}' is at version ${int(current.version)}, not ${version}: another change landed first. Read it again.`,
    );
  }

  async admit(request: AdmitRequest): Promise<ConversationHeader> {
    return this.transaction(async (query) => {
      const s = this.statement()
        .sql(`UPDATE ${this.n().conversations} SET version = version + 1, updated_at = `)
        .value(this.nowMs())
        .sql(", turn = ")
        .value(request.turn)
        .sql(" WHERE id = ")
        .value(request.conversation)
        .sql(" AND version = ")
        .value(request.version)
        .sql(` RETURNING ${SqlConversationStore.HEADER_COLUMNS}`);
      const [row] = await query(s);
      if (!row) throw await this.versionConflict(query, request.conversation, request.version);
      await this.bind(query, request.conversation, request.attachments, millisOf(request.expiredBefore));
      return this.header(row);
    });
  }

  /**
   * Binds each attachment to the conversation, inside the caller's transaction:
   * an unreleased row that is pending (and, with a cutoff, registered at or
   * after it) or already this conversation's. Any other refuses the whole write.
   * The conditions sit on the row's own UPDATE, so a release racing the bind is
   * re-checked against the row it committed.
   */
  private async bind(query: Query, conversation: string, ids: readonly string[], expiredBefore?: number): Promise<void> {
    const now = this.nowMs();
    for (const id of ids) {
      const s = this.statement()
        .sql(`UPDATE ${this.n().attachments} SET conversation_id = `)
        .value(conversation)
        .sql(", bound_at = COALESCE(bound_at, ")
        .value(now)
        .sql(") WHERE id = ")
        .value(id)
        .sql(" AND released_at IS NULL AND (conversation_id = ")
        .value(conversation)
        .sql(" OR (conversation_id IS NULL");
      if (expiredBefore !== undefined) s.sql(" AND created_at >= ").value(expiredBefore);
      s.sql(")) RETURNING id");
      const bound = await query(s);
      if (bound.length === 0) throw attachmentNotFound(id);
    }
  }

  async delete(conversation: string): Promise<void> {
    await this.transaction(async (query) => {
      const gone = await query(
        this.statement().sql(`DELETE FROM ${this.n().conversations} WHERE id = `).value(conversation).sql(" RETURNING id"),
      );
      if (gone.length === 0) throw conversationNotFound(conversation);
      await query(this.statement().sql(`DELETE FROM ${this.n().approvals} WHERE conversation_id = `).value(conversation));
      await query(this.statement().sql(`DELETE FROM ${this.n().entries} WHERE conversation_id = `).value(conversation));
      await query(this.statement().sql(`DELETE FROM ${this.n().subagentEntries} WHERE conversation_id = `).value(conversation));
      await query(this.statement().sql(`DELETE FROM ${this.n().subagentRuns} WHERE conversation_id = `).value(conversation));
      // Before the release: this waits out a settlement holding a task's row, so
      // the files it bound are released below.
      await query(this.statement().sql(`DELETE FROM ${this.n().tasks} WHERE conversation_id = `).value(conversation));
      await query(
        this.statement()
          .sql(`UPDATE ${this.n().attachments} SET released_at = `)
          .value(this.nowMs())
          .sql(" WHERE conversation_id = ")
          .value(conversation)
          .sql(" AND released_at IS NULL"),
      );
    });
  }

  // --- attachments -------------------------------------------------------

  private static readonly ATTACHMENT_COLUMNS = "id, conversation_id, name, created_at, bound_at";

  private attachment(row: Row): AttachmentRecord {
    return {
      id: row.id as string,
      conversation: (row.conversation_id as string | null) ?? null,
      name: (row.name as string | null) ?? null,
      createdAt: stamp(row.created_at),
      boundAt: row.bound_at === null || row.bound_at === undefined ? null : stamp(row.bound_at),
    };
  }

  async registerAttachment(request: RegisterAttachmentRequest): Promise<AttachmentRecord> {
    const binding = request.binding;
    if (binding === undefined) return this.insertAttachment(this.query, request, null);
    return this.transaction(async (query) => {
      // Fenced as an append, so a superseded turn registers nothing.
      const fenced = await query(
        this.statement()
          .sql(`UPDATE ${this.n().conversations} SET updated_at = `)
          .value(this.nowMs())
          .sql(" WHERE id = ")
          .value(binding.conversation)
          .sql(" AND turn = ")
          .value(binding.turn)
          .sql(" RETURNING id"),
      );
      if (fenced.length === 0) throw await this.fenceFailure(query, binding.conversation, binding.turn);
      return this.insertAttachment(query, request, binding.conversation);
    });
  }

  /** Inserts a row pending (`conversation` null) or bound. A caller-minted id that
   *  exists answers its record only in the state this insert would have left it. */
  private async insertAttachment(
    query: Query,
    request: RegisterAttachmentRequest,
    conversation: string | null,
  ): Promise<AttachmentRecord> {
    const now = this.nowMs();
    const s = this.statement()
      .sql(`INSERT INTO ${this.n().attachments} (id, conversation_id, name, created_at, bound_at, released_at) VALUES (`)
      .value(request.id)
      .sql(", ")
      .value(conversation)
      .sql(", ")
      .value(request.name ?? null)
      .sql(", ")
      .value(now)
      .sql(", ")
      .value(conversation === null ? null : now)
      .sql(`, NULL) ON CONFLICT (id) DO NOTHING RETURNING ${SqlConversationStore.ATTACHMENT_COLUMNS}`);
    const [row] = await query(s);
    if (row) return this.attachment(row);
    const [existing] = await query(
      this.statement()
        .sql(`SELECT ${SqlConversationStore.ATTACHMENT_COLUMNS} FROM ${this.n().attachments} WHERE id = `)
        .value(request.id)
        .sql(" AND released_at IS NULL"),
    );
    if (!existing || ((existing.conversation_id as string | null) ?? null) !== conversation) {
      throw attachmentNotFound(request.id);
    }
    return this.attachment(existing);
  }

  async readAttachment(attachment: string): Promise<AttachmentRecord> {
    const s = this.statement()
      .sql(`SELECT ${SqlConversationStore.ATTACHMENT_COLUMNS} FROM ${this.n().attachments} WHERE id = `)
      .value(attachment)
      .sql(" AND released_at IS NULL");
    const [row] = await this.query(s);
    if (!row) throw attachmentNotFound(attachment);
    return this.attachment(row);
  }

  async expireAttachments(request: ExpireAttachmentsRequest): Promise<{ ids: string[] }> {
    const a = this.n().attachments;
    const cutoff = millisOf(request.expiredBefore);
    // The outer conditions repeat the inner ones, so a row a concurrent
    // admission bound is skipped when this statement reaches it.
    const release = this.statement()
      .sql(`UPDATE ${a} SET released_at = `)
      .value(this.nowMs())
      .sql(" WHERE conversation_id IS NULL AND released_at IS NULL AND created_at < ")
      .value(cutoff)
      .sql(` AND id IN (SELECT id FROM ${a} WHERE conversation_id IS NULL AND released_at IS NULL AND created_at < `)
      .value(cutoff)
      .sql(" ORDER BY created_at LIMIT ")
      .value(request.limit)
      .sql(")");
    await this.query(release);
    const released = this.statement()
      .sql(`SELECT id FROM ${a} WHERE released_at IS NOT NULL ORDER BY released_at, id LIMIT `)
      .value(request.limit);
    return { ids: (await this.query(released)).map((row) => row.id as string) };
  }

  async forgetAttachments(request: { readonly ids: readonly string[] }): Promise<void> {
    if (request.ids.length === 0) return;
    const s = this.statement().sql(`DELETE FROM ${this.n().attachments} WHERE released_at IS NOT NULL AND id IN (`);
    request.ids.forEach((id, i) => s.sql(i === 0 ? "" : ", ").value(id));
    s.sql(")");
    await this.query(s);
  }

  async list(request: ListRequest): Promise<Page<ConversationHeader>> {
    const filter = (s: Statement) => {
      s.sql(" WHERE 1 = 1");
      if (request.owner !== "all") {
        s.sql(" AND ");
        ownedBy(s, request.owner);
      }
      if (request.archived !== undefined) s.sql(" AND archived = ").value(request.archived ? 1 : 0);
      if (request.query !== undefined && request.query !== "") {
        s.sql(" AND LOWER(title) LIKE LOWER(").value(`%${escapeLike(request.query)}%`).sql(") ESCAPE '\\'");
      }
    };
    const count = this.statement().sql(`SELECT COUNT(*) AS total FROM ${this.n().conversations}`);
    filter(count);
    const [{ total }] = (await this.query(count)) as [Row];

    const s = this.statement().sql(`SELECT ${SqlConversationStore.HEADER_COLUMNS} FROM ${this.n().conversations}`);
    filter(s);
    if (request.cursor !== undefined) {
      const [updated, id, direction] = decodeCursor("list", request.cursor);
      if (typeof updated !== "number" || typeof id !== "string" || direction !== request.direction) throw cursorInvalid();
      const after = request.direction === "asc" ? ">" : "<";
      s.sql(` AND (updated_at ${after} `).value(updated).sql(" OR (updated_at = ").value(updated).sql(` AND id ${after} `).value(id).sql("))");
    }
    const order = request.direction === "asc" ? "ASC" : "DESC";
    s.sql(` ORDER BY updated_at ${order}, id ${order} LIMIT `).value(request.limit + 1);
    const rows = await this.query(s);
    const more = rows.length > request.limit;
    const page = rows.slice(0, request.limit);
    const last = page.at(-1);
    return {
      rows: page.map((row) => this.header(row)),
      total: int(total),
      next: more && last ? encodeCursor("list", [int(last.updated_at), last.id, request.direction]) : null,
    };
  }

  // --- entries -----------------------------------------------------------

  /** Columns of an entry with its sibling facts, read through the (conversation, parent, sequence) index. */
  private entryColumns(alias: string): string {
    const e = this.n().entries;
    const sib = (select: string, cond: string, order = "") =>
      `(SELECT ${select} FROM ${e} s WHERE s.conversation_id = ${alias}.conversation_id AND s.parent_id = ${alias}.parent_id${cond}${order})`;
    return (
      `${alias}.id AS id, ${alias}.parent_id AS parent_id, ${alias}.seq AS seq, ${alias}.depth AS depth, ` +
      `${alias}.turn AS turn, ${alias}.message AS message, ${alias}.created_at AS created_at, ` +
      `${sib("COUNT(*)", ` AND s.seq <= ${alias}.seq`)} AS pos, ` +
      `${sib("COUNT(*)", "")} AS sibling_count, ` +
      `${sib("s.id", ` AND s.seq < ${alias}.seq`, " ORDER BY s.seq DESC LIMIT 1")} AS previous_id, ` +
      `${sib("s.id", ` AND s.seq > ${alias}.seq`, " ORDER BY s.seq ASC LIMIT 1")} AS next_id`
    );
  }

  private siblings(row: Row): Siblings {
    return {
      position: int(row.pos),
      count: int(row.sibling_count),
      previous: (row.previous_id as string | null) ?? null,
      next: (row.next_id as string | null) ?? null,
    };
  }

  private entry(row: Row): StoredEntry {
    return {
      id: row.id as string,
      parent: parentOf(row.parent_id),
      sequence: int(row.seq),
      depth: int(row.depth),
      turn: row.turn as string,
      createdAt: stamp(row.created_at),
      message: decodeJsonValue(row.message as string),
      siblings: this.siblings(row),
    };
  }

  /** The leaf of the branch through `through`: below it, the most recently appended child at each step. */
  private async leafBelow(conversation: string, through: string): Promise<{ id: string; depth: number }> {
    const e = this.n().entries;
    const s = this.statement();
    s.sql(`WITH RECURSIVE down(id, depth) AS (SELECT id, depth FROM ${e} WHERE conversation_id = `)
      .value(conversation)
      .sql(" AND id = ")
      .value(through)
      .sql(` UNION ALL SELECT c.id, c.depth FROM ${e} c JOIN down d ON c.parent_id = d.id WHERE c.conversation_id = `)
      .value(conversation)
      .sql(` AND NOT EXISTS (SELECT 1 FROM ${e} c2 WHERE c2.conversation_id = c.conversation_id AND c2.parent_id = c.parent_id AND c2.seq > c.seq)) `)
      .sql("SELECT id, depth FROM down ORDER BY depth DESC LIMIT 1");
    const [row] = await this.query(s);
    if (!row) throw entryNotFound(conversation, through);
    return { id: row.id as string, depth: int(row.depth) };
  }

  private async latestLeaf(conversation: string): Promise<{ id: string; depth: number } | undefined> {
    const s = this.statement()
      .sql(`SELECT id, depth FROM ${this.n().entries} WHERE conversation_id = `)
      .value(conversation)
      .sql(" ORDER BY seq DESC LIMIT 1");
    const [row] = await this.query(s);
    return row ? { id: row.id as string, depth: int(row.depth) } : undefined;
  }

  async entries(request: EntriesRequest): Promise<Page<EntryRow>> {
    const { conversation, limit } = request;
    await this.headerRow(this.query, conversation);
    const leaf =
      request.through !== undefined
        ? await this.leafBelow(conversation, request.through)
        : await this.latestLeaf(conversation);
    if (!leaf) return { rows: [], total: 0, next: null };

    let start: string | undefined = leaf.id;
    if (request.cursor !== undefined) {
      const [resumeAbove] = decodeCursor("entries", request.cursor);
      if (typeof resumeAbove !== "string") throw cursorInvalid();
      const s = this.statement()
        .sql(`SELECT parent_id FROM ${this.n().entries} WHERE conversation_id = `)
        .value(conversation)
        .sql(" AND id = ")
        .value(resumeAbove);
      const [row] = await this.query(s);
      if (!row) throw cursorInvalid();
      start = row.parent_id === ROOT ? undefined : (row.parent_id as string);
    }
    if (start === undefined) return { rows: [], total: leaf.depth, next: null };

    const e = this.n().entries;
    const s = this.statement();
    s.sql(`WITH RECURSIVE walk(id, parent_id, n) AS (SELECT id, parent_id, 1 FROM ${e} WHERE conversation_id = `)
      .value(conversation)
      .sql(" AND id = ")
      .value(start)
      .sql(` UNION ALL SELECT x.id, x.parent_id, w.n + 1 FROM ${e} x JOIN walk w ON x.id = w.parent_id WHERE x.conversation_id = `)
      .value(conversation)
      .sql(" AND w.n < ")
      .value(limit + 1)
      .sql(`) SELECT ${this.entryColumns("e")} FROM walk w JOIN ${e} e ON e.id = w.id ORDER BY w.n`);
    const found = await this.query(s);
    const more = found.length > limit;
    const page = found.slice(0, limit);

    const approvals = await this.approvalsOf(
      conversation,
      page.map((row) => row.id as string),
    );
    const tasks = await this.tasksOf(
      conversation,
      page.map((row) => row.id as string),
    );
    const runs = await this.runsOf(
      conversation,
      page.map((row) => row.id as string),
    );
    const rows: EntryRow[] = page.map((row) => ({
      ...this.entry(row),
      approvals: approvals.get(row.id as string) ?? [],
      tasks: tasks.get(row.id as string) ?? [],
      subagentRuns: runs.get(row.id as string) ?? [],
    }));
    return { rows, total: leaf.depth, next: more ? encodeCursor("entries", [rows.at(-1)!.id]) : null };
  }

  /** Fences on the current turn, locks the header row and takes the next
   *  sequence in one statement. */
  private async claimSequence(query: Query, conversation: string, turn: string): Promise<number> {
    const claimed = await query(
      this.statement()
        .sql(`UPDATE ${this.n().conversations} SET next_sequence = next_sequence + 1, updated_at = `)
        .value(this.nowMs())
        .sql(" WHERE id = ")
        .value(conversation)
        .sql(" AND turn = ")
        .value(turn)
        .sql(" RETURNING next_sequence"),
    );
    if (claimed.length === 0) throw await this.fenceFailure(query, conversation, turn);
    return int(claimed[0]!.next_sequence);
  }

  async append(request: AppendRequest): Promise<StoredEntry> {
    const message = request.message;
    return this.transaction(async (query) => {
      const e = this.n().entries;
      const now = this.nowMs();
      const sequence = await this.claimSequence(query, request.conversation, request.turn);

      let depth = 1;
      if (request.parent !== null) {
        const [parent] = await query(
          this.statement()
            .sql(`SELECT depth FROM ${e} WHERE conversation_id = `)
            .value(request.conversation)
            .sql(" AND id = ")
            .value(request.parent),
        );
        if (!parent) throw entryNotFound(request.conversation, request.parent);
        depth = int(parent.depth) + 1;
        const pending = await query(
          this.statement()
            .sql(`SELECT approval_id FROM ${this.n().approvals} WHERE conversation_id = `)
            .value(request.conversation)
            .sql(" AND entry_id = ")
            .value(request.parent)
            .sql(" AND decided_at IS NULL LIMIT 1"),
        );
        if (pending.length > 0) {
          throw conflict(
            `Entry '${request.parent}' has an undecided approval ('${pending[0]!.approval_id}'); nothing may follow it until every approval is decided.`,
          );
        }
      }

      await this.bind(query, request.conversation, request.attachments);
      await query(
        this.statement()
          .sql(`INSERT INTO ${e} (id, conversation_id, parent_id, seq, depth, turn, message, created_at) VALUES (`)
          .value(request.id)
          .sql(", ")
          .value(request.conversation)
          .sql(", ")
          .value(request.parent ?? ROOT)
          .sql(", ")
          .value(sequence)
          .sql(", ")
          .value(depth)
          .sql(", ")
          .value(request.turn)
          .sql(", ")
          .value(encodeJsonValue(message))
          .sql(", ")
          .value(now)
          .sql(")"),
      );
      await this.markTold(query, request);
      const [row] = await query(
        this.statement()
          .sql(`SELECT ${this.entryColumns("e")} FROM ${e} e WHERE e.conversation_id = `)
          .value(request.conversation)
          .sql(" AND e.id = ")
          .value(request.id),
      );
      return this.entry(row!);
    });
  }

  /** Why a fenced write matched no header: unknown conversation, or another turn is current. */
  private async fenceFailure(query: Query, conversation: string, turn: string): Promise<Error> {
    const header = await this.headerRow(query, conversation);
    const current = (header.turn as string | null) ?? null;
    return conflict(
      current === null
        ? `Conversation '${conversation}' has admitted no turn, so turn '${turn}' may not write to it; admit it with Admit first.`
        : `Turn '${turn}' has been superseded by turn '${current}' on conversation '${conversation}'.`,
    );
  }

  /** Marks the ended tasks of the conversation the entry tells of, inside its
   *  append. The first entry to tell of a task stays the recorded one. */
  private async markTold(query: Query, request: AppendRequest): Promise<void> {
    if (request.notifiedTasks.length === 0) return;
    const s = this.statement()
      .sql(`UPDATE ${this.n().tasks} SET told_entry_id = `)
      .value(request.id)
      .sql(" WHERE conversation_id = ")
      .value(request.conversation)
      .sql(" AND state <> 'running' AND told_entry_id IS NULL AND id IN (");
    request.notifiedTasks.forEach((id, i) => s.sql(i === 0 ? "" : ", ").value(id));
    s.sql(")");
    await query(s);
  }

  /** Refuses an entry the conversation does not hold, or one without the call.
   *  `lists` names the message members searched; `run` reads a run's entry
   *  instead of the transcript's. */
  private async requireCall(
    query: Query,
    conversation: string,
    entry: string,
    toolCallId: string,
    lists: ReadonlyArray<"toolCalls" | "textCalls">,
    run?: string,
  ): Promise<void> {
    const s = this.statement()
      .sql(`SELECT message FROM ${run === undefined ? this.n().entries : this.n().subagentEntries} WHERE conversation_id = `)
      .value(conversation)
      .sql(" AND id = ")
      .value(entry);
    if (run !== undefined) s.sql(" AND run_id = ").value(run);
    const [row] = await query(s);
    if (!row) throw entryNotFound(conversation, entry);
    const message = decodeJsonValue(row.message as string) as Partial<Record<"toolCalls" | "textCalls", Array<{ id?: string }>>>;
    if (!lists.some((list) => message[list]?.some((call) => call.id === toolCallId))) {
      throw toolCallNotFound(entry, toolCallId);
    }
  }

  // --- subagent runs -----------------------------------------------------

  private static readonly RUN_COLUMNS = "id, conversation_id, entry_id, tool_call_id, name, parent_run_id";

  private subagentRun(row: Row): SubagentRun {
    const parentId = row.parent_run_id as string | null | undefined;
    return {
      id: row.id as string,
      name: row.name as string,
      toolCallId: row.tool_call_id as string,
      ...(parentId === null || parentId === undefined ? {} : { parentId }),
    };
  }

  private async runRow(query: Query, id: string): Promise<Row | undefined> {
    const s = this.statement()
      .sql(`SELECT ${SqlConversationStore.RUN_COLUMNS} FROM ${this.n().subagentRuns} WHERE id = `)
      .value(id);
    const [row] = await query(s);
    return row;
  }

  private async runsOf(conversation: string, entries: string[]): Promise<Map<string, SubagentRun[]>> {
    const byEntry = new Map<string, SubagentRun[]>();
    if (entries.length === 0) return byEntry;
    const s = this.statement()
      .sql(`SELECT ${SqlConversationStore.RUN_COLUMNS} FROM ${this.n().subagentRuns} WHERE conversation_id = `)
      .value(conversation)
      .sql(" AND entry_id IN (");
    entries.forEach((id, i) => s.sql(i === 0 ? "" : ", ").value(id));
    s.sql(") ORDER BY created_at, run_key");
    for (const row of await this.query(s)) {
      const list = byEntry.get(row.entry_id as string) ?? [];
      list.push(this.subagentRun(row));
      byEntry.set(row.entry_id as string, list);
    }
    return byEntry;
  }

  /** Records the run with its first entry, inside that entry's append; a later
   *  one must name the run as it was recorded. */
  private async recordRun(query: Query, request: AppendSubagentEntryRequest): Promise<void> {
    const { conversation, entry, run } = request;
    let recorded = await this.runRow(query, run.id);
    if (!recorded) {
      await this.requireCall(query, conversation, entry, run.toolCallId, ["toolCalls"], run.parentId);
      const now = this.nowMs();
      const inserted = await query(
        this.statement()
          .sql(`INSERT INTO ${this.n().subagentRuns} (run_key, id, conversation_id, entry_id, tool_call_id, name, parent_run_id, created_at) VALUES (`)
          .value(newInternalId(now))
          .sql(", ")
          .value(run.id)
          .sql(", ")
          .value(conversation)
          .sql(", ")
          .value(entry)
          .sql(", ")
          .value(run.toolCallId)
          .sql(", ")
          .value(run.name)
          .sql(", ")
          .value(run.parentId ?? null)
          .sql(", ")
          .value(now)
          .sql(") ON CONFLICT DO NOTHING RETURNING id"),
      );
      if (inserted.length > 0) return;
      // Either the id was taken meanwhile, or the call has another run.
      recorded = await this.runRow(query, run.id);
      if (!recorded) {
        throw conflict(`Tool call '${run.toolCallId}' of entry '${entry}' already has a subagent run, so run '${run.id}' cannot be recorded for it.`);
      }
    }
    if (
      recorded.conversation_id !== conversation ||
      recorded.entry_id !== entry ||
      recorded.tool_call_id !== run.toolCallId ||
      recorded.name !== run.name ||
      (recorded.parent_run_id ?? null) !== (run.parentId ?? null)
    ) {
      throw conflict(`Subagent run '${run.id}' is already recorded differently: its call, name or parent does not match.`);
    }
  }

  /** The newest entry of a run; its `depth` is how many the run has. */
  private async lastOfRun(query: Query, run: string): Promise<{ id: string; depth: number } | undefined> {
    const s = this.statement()
      .sql(`SELECT id, depth FROM ${this.n().subagentEntries} WHERE run_id = `)
      .value(run)
      .sql(" ORDER BY depth DESC LIMIT 1");
    const [row] = await query(s);
    return row ? { id: row.id as string, depth: int(row.depth) } : undefined;
  }

  private runEntry(row: Row, parent: string | null, runs: readonly SubagentRun[]): SubagentEntryRow {
    return {
      id: row.id as string,
      parent,
      sequence: int(row.seq),
      depth: int(row.depth),
      turn: row.turn as string,
      createdAt: stamp(row.created_at),
      message: decodeJsonValue(row.message as string),
      siblings: { position: 1, count: 1, previous: null, next: null },
      subagentRuns: runs,
    };
  }

  private static readonly RUN_ENTRY_COLUMNS = "id, seq, depth, turn, message, created_at";

  async appendSubagentEntry(request: AppendSubagentEntryRequest): Promise<SubagentEntryRow> {
    return this.transaction(async (query) => {
      const { conversation, run } = request;
      const sequence = await this.claimSequence(query, conversation, request.turn);
      await this.recordRun(query, request);
      await this.bind(query, conversation, request.attachments);
      const previous = await this.lastOfRun(query, run.id);
      const s = this.statement()
        .sql(`INSERT INTO ${this.n().subagentEntries} (id, conversation_id, run_id, seq, depth, turn, message, created_at) VALUES (`)
        .value(request.id)
        .sql(", ")
        .value(conversation)
        .sql(", ")
        .value(run.id)
        .sql(", ")
        .value(sequence)
        .sql(", ")
        .value((previous?.depth ?? 0) + 1)
        .sql(", ")
        .value(request.turn)
        .sql(", ")
        .value(encodeJsonValue(request.message))
        .sql(", ")
        .value(this.nowMs())
        .sql(`) RETURNING ${SqlConversationStore.RUN_ENTRY_COLUMNS}`);
      const [row] = await query(s);
      return this.runEntry(row!, previous?.id ?? null, []);
    });
  }

  async subagentEntries(request: SubagentEntriesRequest): Promise<Page<SubagentEntryRow>> {
    const { conversation, id, limit } = request;
    await this.headerRow(this.query, conversation);
    const run = await this.runRow(this.query, id);
    if (!run || run.conversation_id !== conversation) throw subagentRunNotFound(conversation, id);

    let below: number | undefined;
    if (request.cursor !== undefined) {
      const [of, depth] = decodeCursor("subagent-entries", request.cursor);
      if (of !== id || typeof depth !== "number") throw cursorInvalid();
      below = depth;
    }
    const s = this.statement()
      .sql(`SELECT ${SqlConversationStore.RUN_ENTRY_COLUMNS} FROM ${this.n().subagentEntries} WHERE run_id = `)
      .value(id);
    if (below !== undefined) s.sql(" AND depth < ").value(below);
    s.sql(" ORDER BY depth DESC LIMIT ").value(limit + 1);
    const found = await this.query(s);
    const page = found.slice(0, limit);
    const runs = await this.runsOf(
      conversation,
      page.map((row) => row.id as string),
    );
    // Newest first, so the row after an entry is the one it follows.
    const rows = page.map((row, i) =>
      this.runEntry(row, (found[i + 1]?.id as string | undefined) ?? null, runs.get(row.id as string) ?? []),
    );
    const newest = below === undefined ? rows[0] : await this.lastOfRun(this.query, id);
    // Deleted with its conversation since the run was found.
    if (!newest) throw subagentRunNotFound(conversation, id);
    const total = newest.depth;
    const next = found.length > limit ? encodeCursor("subagent-entries", [id, rows.at(-1)!.depth]) : null;
    return { rows, total, next };
  }

  // --- tasks -------------------------------------------------------------

  /** Without `task_key` and `told_entry_id`, which no answer carries. */
  private static readonly TASK_COLUMNS =
    "id, conversation_id, entry_id, turn, tool_call_id, name, state, content, started_at, ended_at";

  private task(row: Row): TaskRecord {
    const ended = row.ended_at !== null && row.ended_at !== undefined;
    return {
      id: row.id as string,
      conversation: row.conversation_id as string,
      entry: row.entry_id as string,
      turn: row.turn as string,
      toolCallId: row.tool_call_id as string,
      name: row.name as string,
      state: row.state as TaskRecord["state"],
      content: ended ? decodeJsonValue(row.content as string) : null,
      startedAt: stamp(row.started_at),
      endedAt: ended ? stamp(row.ended_at) : null,
    };
  }

  private async taskRow(query: Query, id: string, conversation?: string): Promise<Row | undefined> {
    const s = this.statement()
      .sql(`SELECT ${SqlConversationStore.TASK_COLUMNS} FROM ${this.n().tasks} WHERE id = `)
      .value(id);
    if (conversation !== undefined) s.sql(" AND conversation_id = ").value(conversation);
    const [row] = await query(s);
    return row;
  }

  private async taskRowByCall(query: Query, conversation: string, entry: string, toolCallId: string): Promise<Row | undefined> {
    const s = this.statement()
      .sql(`SELECT ${SqlConversationStore.TASK_COLUMNS} FROM ${this.n().tasks} WHERE conversation_id = `)
      .value(conversation)
      .sql(" AND entry_id = ")
      .value(entry)
      .sql(" AND tool_call_id = ")
      .value(toolCallId);
    const [row] = await query(s);
    return row;
  }

  private async tasksOf(conversation: string, entries: string[]): Promise<Map<string, TaskRecord[]>> {
    const byEntry = new Map<string, TaskRecord[]>();
    if (entries.length === 0) return byEntry;
    const s = this.statement()
      .sql(`SELECT ${SqlConversationStore.TASK_COLUMNS} FROM ${this.n().tasks} WHERE conversation_id = `)
      .value(conversation)
      .sql(" AND entry_id IN (");
    entries.forEach((id, i) => s.sql(i === 0 ? "" : ", ").value(id));
    s.sql(") ORDER BY started_at, task_key");
    for (const row of await this.query(s)) {
      const list = byEntry.get(row.entry_id as string) ?? [];
      list.push(this.task(row));
      byEntry.set(row.entry_id as string, list);
    }
    return byEntry;
  }

  async createTask(request: CreateTaskRequest): Promise<TaskRecord> {
    return this.transaction(async (query) => {
      const now = this.nowMs();
      const fenced = await query(
        this.statement()
          .sql(`UPDATE ${this.n().conversations} SET updated_at = `)
          .value(now)
          .sql(" WHERE id = ")
          .value(request.conversation)
          .sql(" AND turn = ")
          .value(request.turn)
          .sql(" RETURNING id"),
      );
      if (fenced.length === 0) throw await this.fenceFailure(query, request.conversation, request.turn);
      await this.requireCall(query, request.conversation, request.entry, request.toolCallId, ["toolCalls"]);

      const s = this.statement()
        .sql(`INSERT INTO ${this.n().tasks} (task_key, id, conversation_id, entry_id, tool_call_id, name, turn, state, content, started_at, ended_at, told_entry_id) VALUES (`)
        .value(newInternalId(now))
        .sql(", ")
        .value(request.id)
        .sql(", ")
        .value(request.conversation)
        .sql(", ")
        .value(request.entry)
        .sql(", ")
        .value(request.toolCallId)
        .sql(", ")
        .value(request.name)
        .sql(", ")
        .value(request.turn)
        .sql(", 'running', NULL, ")
        .value(now)
        .sql(`, NULL, NULL) ON CONFLICT DO NOTHING RETURNING ${SqlConversationStore.TASK_COLUMNS}`);
      const [inserted] = await query(s);
      if (inserted) return this.task(inserted);
      const sameId = await this.taskRow(query, request.id);
      if (sameId) {
        if (sameId.conversation_id !== request.conversation || sameId.entry_id !== request.entry || sameId.tool_call_id !== request.toolCallId) {
          throw conflict(`Task '${request.id}' is already recorded for another tool call.`);
        }
        return this.task(sameId);
      }
      const sameCall = await this.taskRowByCall(query, request.conversation, request.entry, request.toolCallId);
      throw conflict(`Tool call '${request.toolCallId}' of entry '${request.entry}' already has task '${sameCall!.id}', so task '${request.id}' cannot be recorded for it.`);
    });
  }

  async settleTask(request: SettleTaskRequest): Promise<TaskRecord> {
    return this.transaction(async (query) => {
      // Conditional on the row's own state, so of two settlements one matches.
      const s = this.statement()
        .sql(`UPDATE ${this.n().tasks} SET state = `)
        .value(request.state)
        .sql(", content = ")
        .value(encodeJsonValue(request.content))
        .sql(", ended_at = ")
        .value(this.nowMs())
        .sql(" WHERE id = ")
        .value(request.id)
        .sql(` AND state = 'running' RETURNING ${SqlConversationStore.TASK_COLUMNS}`);
      const [settled] = await query(s);
      if (!settled) {
        const existing = await this.taskRow(query, request.id);
        if (!existing) throw taskNotFound(request.id);
        return this.task(existing);
      }
      await this.bind(query, settled.conversation_id as string, request.attachments);
      return this.task(settled);
    });
  }

  async readTask(request: ReadTaskRequest): Promise<TaskRecord> {
    const row = await this.taskRow(this.query, request.id, request.conversation);
    if (!row) throw taskNotFound(request.id, request.conversation);
    return this.task(row);
  }

  async pendingTasks(conversation: string): Promise<{ tasks: TaskRecord[] }> {
    await this.headerRow(this.query, conversation);
    // A running task is never marked told, so an unmarked row is a pending one.
    const s = this.statement()
      .sql(`SELECT ${SqlConversationStore.TASK_COLUMNS} FROM ${this.n().tasks} WHERE conversation_id = `)
      .value(conversation)
      .sql(" AND told_entry_id IS NULL ORDER BY started_at, task_key");
    return { tasks: (await this.query(s)).map((row) => this.task(row)) };
  }

  // --- approvals ---------------------------------------------------------

  private approval(row: Row): ApprovalRecord {
    return {
      id: row.approval_id as string,
      toolCallId: row.tool_call_id as string,
      requestedAt: stamp(row.requested_at),
      decision:
        row.decided_at === null || row.decided_at === undefined
          ? null
          : {
              approved: int(row.approved) !== 0,
              ...(row.reason === null || row.reason === undefined ? {} : { reason: row.reason as string }),
              decidedAt: stamp(row.decided_at),
              turn: row.decided_turn as string,
            },
    };
  }

  private async approvalsOf(conversation: string, entries: string[]): Promise<Map<string, ApprovalRecord[]>> {
    const byEntry = new Map<string, ApprovalRecord[]>();
    if (entries.length === 0) return byEntry;
    const s = this.statement()
      .sql(`SELECT * FROM ${this.n().approvals} WHERE conversation_id = `)
      .value(conversation)
      .sql(" AND entry_id IN (");
    entries.forEach((id, i) => s.sql(i === 0 ? "" : ", ").value(id));
    s.sql(") ORDER BY requested_at, approval_id");
    for (const row of await this.query(s)) {
      const list = byEntry.get(row.entry_id as string) ?? [];
      list.push(this.approval(row));
      byEntry.set(row.entry_id as string, list);
    }
    return byEntry;
  }

  async recordApproval(request: RecordApprovalRequest): Promise<ApprovalRecord> {
    return this.transaction(async (query) => {
      const a = this.n().approvals;
      const now = this.nowMs();
      const fenced = await query(
        this.statement()
          .sql(`UPDATE ${this.n().conversations} SET updated_at = `)
          .value(now)
          .sql(" WHERE id = ")
          .value(request.conversation)
          .sql(" AND turn = ")
          .value(request.turn)
          .sql(" RETURNING id"),
      );
      if (fenced.length === 0) throw await this.fenceFailure(query, request.conversation, request.turn);

      await this.requireCall(query, request.conversation, request.entry, request.toolCallId, ["toolCalls", "textCalls"]);

      const existing = await query(
        this.statement()
          .sql(`SELECT * FROM ${a} WHERE conversation_id = `)
          .value(request.conversation)
          .sql(" AND (approval_id = ")
          .value(request.id)
          .sql(" OR (entry_id = ")
          .value(request.entry)
          .sql(" AND tool_call_id = ")
          .value(request.toolCallId)
          .sql("))"),
      );
      const found = existing[0];
      if (found) {
        if (found.approval_id !== request.id || found.entry_id !== request.entry || found.tool_call_id !== request.toolCallId) {
          throw conflict(
            `Approval '${request.id}' does not match the recorded approval '${found.approval_id}' for tool call '${found.tool_call_id}' of entry '${found.entry_id}'.`,
          );
        }
        if (request.decision === undefined) return this.approval(found);
        if (found.decided_at !== null && found.decided_at !== undefined) {
          throw conflict(`Approval '${request.id}' has already been decided.`);
        }
        const s = this.statement()
          .sql(`UPDATE ${a} SET decided_at = `)
          .value(now)
          .sql(", approved = ")
          .value(request.decision.approved ? 1 : 0)
          .sql(", reason = ")
          .value(request.decision.reason ?? null)
          .sql(", decided_turn = ")
          .value(request.turn)
          .sql(" WHERE conversation_id = ")
          .value(request.conversation)
          .sql(" AND approval_id = ")
          .value(request.id)
          .sql(" AND decided_at IS NULL RETURNING *");
        const [updated] = await query(s);
        if (!updated) throw conflict(`Approval '${request.id}' has already been decided.`);
        return this.approval(updated);
      }

      const decision = request.decision;
      const s = this.statement()
        .sql(`INSERT INTO ${a} (conversation_id, approval_id, entry_id, tool_call_id, requested_at, decided_at, approved, reason, decided_turn) VALUES (`)
        .value(request.conversation)
        .sql(", ")
        .value(request.id)
        .sql(", ")
        .value(request.entry)
        .sql(", ")
        .value(request.toolCallId)
        .sql(", ")
        .value(now)
        .sql(", ")
        .value(decision ? now : null)
        .sql(", ")
        .value(decision ? (decision.approved ? 1 : 0) : null)
        .sql(", ")
        .value(decision?.reason ?? null)
        .sql(", ")
        .value(decision ? request.turn : null)
        .sql(") RETURNING *");
      const [inserted] = await query(s);
      return this.approval(inserted!);
    });
  }
}

export const store = {
  schema: { type: "object", additionalProperties: true },
  async create(resource: StoreResource, ctx: ResourceContext) {
    return new SqlConversationStore(resource, ctx);
  },
};
