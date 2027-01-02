import {
  INVITATION_STORE_ABI,
  type InvitationSort,
  type InvitationStore as InvitationStoreContract,
  type ListInvitationsRequest,
  type RealmInvitationKey,
  type SaveInvitationRequest,
  type StoredInvitation,
} from "@telorun/identity";
import {
  celDurationFromNanos,
  isCelDuration,
  timestampNanos,
  type CelDuration,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { RowSweep, SqlFragments, SWEEP_BATCH_ROWS } from "@telorun/sql";
import { newInternalId } from "./internal-id.js";
import { isInstantText } from "./instant-text.js";
import { InvitationStorage } from "./invitation-storage.js";
import { CONTROL, followingCondition, searchCondition, where } from "./keyset.js";
import type { Row, TableStoreManifest } from "./table-storage.js";

/** How often lapsed rows are reclaimed. */
const SWEEP_INTERVAL_NANOS = 60_000_000_000n;

/** Where a listing stopped: the sort key of its last row (null for no name) and that row's address. */
type Tail = readonly [key: string | null, email: string];

/** The position a tail of this store names, or undefined for one it did not write. */
function readTail(tail: string, by: InvitationSort["by"]): Tail | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(tail);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return undefined;
  const [key, email] = parsed as [unknown, unknown];
  if (typeof email !== "string" || email.length === 0 || CONTROL.test(email)) return undefined;
  if (key === null) return by === "name" ? [null, email] : undefined;
  if (typeof key !== "string" || CONTROL.test(key)) return undefined;
  if (by === "sentAt" && !isInstantText(key)) return undefined;
  return [key, email];
}

function sweepInterval(): CelDuration {
  const interval = celDurationFromNanos(SWEEP_INTERVAL_NANOS);
  if (!isCelDuration(interval)) throw new RangeError("The invitation sweep's interval is no duration.");
  return interval;
}

/**
 * IdentitySql invitation store — the pending invitations of one table, one row a
 * realm and address. A save is one upsert on that pair, so sendings at once leave
 * one row, and every other statement but the sweep names its realm. Every read judges a row's `kept_until` by the caller's instant; a sweep
 * reclaims the rows that have lapsed by the application's clock, starting at the
 * store's first call, since `init()` performs no I/O.
 */
export class SqlInvitationStore implements ResourceInstance, InvitationStoreContract {
  private readonly sweep: RowSweep;
  private sweeping = false;

  constructor(
    private readonly storage: InvitationStorage,
    private readonly ctx: ResourceContext,
  ) {
    this.sweep = new RowSweep({
      ctx,
      connection: storage.connection,
      retention: sweepInterval(),
      batchStatement: () => this.sweepStatement(),
      failureMessage: "Sweeping lapsed invitations failed; the next pass tries again",
      logAttributes: { "invitation.store": storage.describe },
    });
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  abi(): string {
    return INVITATION_STORE_ABI;
  }

  async saveInvitation(request: SaveInvitationRequest, ctx?: InvokeContext) {
    await this.startSweep();
    const { c, table, schema } = this.storage;
    const instant = (value: CelTimestamp) => schema.instantParameter(value);
    const kept = `held.${c.kept_until} > excluded.${c.sent_at}`;
    /** The stored value while the held record is still kept, else the new one. */
    const staying = (column: string) =>
      `${column} = CASE WHEN ${kept} THEN held.${column} ELSE excluded.${column} END`;
    const unlessGiven = (column: string) =>
      `${column} = CASE WHEN ${kept} AND excluded.${c.name} IS NULL THEN held.${column} ELSE excluded.${column} END`;
    const replaced = [
      c.folded_email,
      c.token_digest,
      c.invited_by_issuer,
      c.invited_by_subject,
      c.sent_at,
      c.expires_at,
      c.kept_until,
    ].map((column) => `${column} = excluded.${column}`);
    const values: (SqlFragments | string | null)[] = [
      newInternalId(Number(timestampNanos(this.ctx.now()) / 1_000_000n)),
      request.id,
      request.realm,
      request.email,
      request.foldedEmail,
      request.name ?? null,
      request.foldedName ?? null,
      request.tokenDigest,
      request.invitedBy.issuer,
      request.invitedBy.subject,
      instant(request.sentAt),
      instant(request.sentAt),
      instant(request.expiresAt),
      instant(request.keptUntil),
    ];
    const statement = new SqlFragments().text(
      `INSERT INTO ${table} AS held (${c.id}, ${c.public_id}, ${c.realm}, ${c.email}, ${c.folded_email}, ${c.name}, ` +
        `${c.folded_name}, ${c.token_digest}, ${c.invited_by_issuer}, ${c.invited_by_subject}, ` +
        `${c.created_at}, ${c.sent_at}, ${c.expires_at}, ${c.kept_until}) VALUES (`,
    );
    values.forEach((value, index) => {
      if (index > 0) statement.text(", ");
      if (value instanceof SqlFragments) statement.append(value);
      else statement.value(value);
    });
    statement.text(
      `) ON CONFLICT (${c.realm}, ${c.email}) DO UPDATE SET ` +
        [
          staying(c.id),
          staying(c.public_id),
          staying(c.created_at),
          unlessGiven(c.name),
          unlessGiven(c.folded_name),
          ...replaced,
        ].join(", ") +
        ` RETURNING ${this.selectList()}`,
    );
    const [row] = (await this.storage.execute(statement, ctx)).rows as Row[];
    if (!row) throw new Error(`${this.storage.describe}: saving an invitation returned no row.`);
    return { outcome: "saved", invitation: this.stored(row) } as const;
  }

  async findInvitation(key: RealmInvitationKey, at: CelTimestamp, ctx?: InvokeContext) {
    await this.startSweep();
    const { c, table } = this.storage;
    const [column, value] =
      "id" in key ? [c.public_id, key.id] : "email" in key ? [c.email, key.email] : [c.token_digest, key.tokenDigest];
    const statement = new SqlFragments()
      .text(`SELECT ${this.selectList()} FROM ${table} WHERE ${column} = `)
      .value(value)
      .text(" AND ")
      .append(this.ofRealm(key.realm))
      .text(" AND ")
      .append(this.kept(at));
    const [row] = (await this.storage.execute(statement, ctx)).rows as Row[];
    return row
      ? ({ outcome: "found", invitation: this.stored(row) } as const)
      : ({ outcome: "absent" } as const);
  }

  /** One page by keyset and one count over the same filters. Order and comparisons are the columns' own, so they agree. */
  async listInvitations(request: ListInvitationsRequest, ctx?: InvokeContext) {
    await this.startSweep();
    const { by, direction } = request.sort;
    const after = request.after === undefined ? undefined : readTail(request.after, by);
    // A tail is client-supplied: one this store cannot read never reaches a statement.
    if (request.after !== undefined && after === undefined) return { outcome: "cursorInvalid" } as const;
    const { c, table, schema } = this.storage;
    const conditions = [this.ofRealm(request.realm), this.kept(request.at)];
    if (request.expired !== undefined) {
      conditions.push(
        new SqlFragments()
          .text(`${c.expires_at} ${request.expired ? "<=" : ">"} `)
          .append(schema.instantParameter(request.at)),
      );
    }
    if (request.search !== undefined) {
      conditions.push(searchCondition(c.folded_email, c.folded_name, request.search));
    }

    const count = new SqlFragments().text(`SELECT COUNT(*) AS total FROM ${table}`);
    where(count, conditions);
    const [counted] = (await this.storage.execute(count, ctx)).rows as Row[];
    const total = Number(counted?.total);

    const ascending = direction === "ascending";
    const statement = new SqlFragments().text(
      `SELECT ${this.selectList()}, ${c.folded_name}, CAST(${c.sent_at} AS text) AS sent_at_text FROM ${table}`,
    );
    const column = by === "name" ? c.folded_name : c.sent_at;
    if (after !== undefined) {
      conditions.push(
        by === "email"
          ? new SqlFragments().text(`${c.email} ${ascending ? ">" : "<"} `).value(after[1])
          : followingCondition({ column, tie: c.email, ascending, nullable: by === "name" }, after),
      );
    }
    where(statement, conditions);
    const word = ascending ? "ASC" : "DESC";
    const order = [`${c.email} ${word}`];
    if (by === "sentAt") order.unshift(`${c.sent_at} ${word}`);
    // The first key puts nameless rows after every named one, whatever the direction.
    if (by === "name") order.unshift(`(${c.folded_name} IS NULL)`, `${c.folded_name} ${word}`);
    statement.text(` ORDER BY ${order.join(", ")} LIMIT `).value(request.limit + 1);
    const rows = (await this.storage.execute(statement, ctx)).rows as Row[];
    const page = rows.slice(0, request.limit);
    const last = page[page.length - 1];
    return {
      outcome: "page",
      invitations: page.map((row) => this.stored(row)),
      total,
      ...(rows.length > request.limit && last ? { next: this.tailOf(last, by) } : {}),
    } as const;
  }

  async deleteInvitation({ realm, id }: { readonly realm: string; readonly id: string }, ctx?: InvokeContext) {
    await this.startSweep();
    const { c, table } = this.storage;
    const statement = new SqlFragments()
      .text(`DELETE FROM ${table} WHERE ${c.public_id} = `)
      .value(id)
      .text(" AND ")
      .append(this.ofRealm(realm))
      .text(` RETURNING ${c.public_id}`);
    const rows = (await this.storage.execute(statement, ctx)).rows;
    return rows.length > 0 ? ({ outcome: "deleted" } as const) : ({ outcome: "absent" } as const);
  }

  /** Starts the sweep once, its first pass at once, on this store's own frame so teardown stops it. */
  private async startSweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    await this.ctx
      .effect("lapsed-invitation sweep", async () => ({ result: undefined, inverse: this.sweep.startAt(0) }))
      .perform();
  }

  /** One bounded batch of lapsed rows, by the application's clock. */
  private sweepStatement(): SqlFragments {
    const { c, table, schema } = this.storage;
    return new SqlFragments()
      .text(`DELETE FROM ${table} WHERE ${c.id} IN (SELECT ${c.id} FROM ${table} WHERE ${c.kept_until} <= `)
      .append(schema.instantParameter(this.ctx.now()))
      .text(` ORDER BY ${c.kept_until} LIMIT `)
      .value(SWEEP_BATCH_ROWS)
      .text(` ${schema.skipLockedClause()})`);
  }

  private ofRealm(realm: string): SqlFragments {
    return new SqlFragments().text(`${this.storage.c.realm} = `).value(realm);
  }

  private kept(at: CelTimestamp): SqlFragments {
    return new SqlFragments().text(`${this.storage.c.kept_until} > `).append(this.storage.schema.instantParameter(at));
  }

  private tailOf(row: Row, by: InvitationSort["by"]): string {
    const email = this.storage.text(row, "email");
    // The instant as the database writes it: a round trip through a date would drop microseconds.
    const key =
      by === "name"
        ? this.storage.optionalText(row, "folded_name")
        : by === "sentAt"
          ? this.storage.text(row, "sent_at_text")
          : email;
    return JSON.stringify([key, email]);
  }

  private selectList(): string {
    const { c } = this.storage;
    return [
      c.public_id,
      c.realm,
      c.email,
      c.name,
      c.token_digest,
      c.invited_by_issuer,
      c.invited_by_subject,
      c.created_at,
      c.sent_at,
      c.expires_at,
    ].join(", ");
  }

  private stored(row: Row): StoredInvitation {
    return {
      realm: this.storage.text(row, "realm"),
      id: this.storage.text(row, "public_id"),
      email: this.storage.text(row, "email"),
      name: this.storage.optionalText(row, "name"),
      tokenDigest: this.storage.text(row, "token_digest"),
      invitedBy: {
        issuer: this.storage.optionalText(row, "invited_by_issuer"),
        subject: this.storage.text(row, "invited_by_subject"),
      },
      createdAt: this.storage.instant(row, "created_at"),
      sentAt: this.storage.instant(row, "sent_at"),
      expiresAt: this.storage.instant(row, "expires_at"),
    };
  }
}

export function register(): void {}

export async function create(resource: TableStoreManifest, ctx: ResourceContext): Promise<SqlInvitationStore> {
  return new SqlInvitationStore(InvitationStorage.resolve(resource, ctx), ctx);
}
