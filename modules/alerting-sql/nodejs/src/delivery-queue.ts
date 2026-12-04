import { randomUUID } from "node:crypto";
import { celTimestampFromMillis, isCelTimestamp } from "@telorun/sdk";
import type { ClaimedDelivery, DeliveryRequest, LeaseRequest } from "@telorun/alerting";
import { SqlFragments, type SqlInstantArithmeticSchema, type SqlLockSchema, readTimestampColumn } from "@telorun/sql";
import { chunked, INSERT_CHUNK, type StatementRunner } from "./sql-statements.js";
import { DELIVERY_COLUMNS, type Quoted } from "./storage-tables.js";

export type DeliverySchema = SqlInstantArithmeticSchema & SqlLockSchema;

/**
 * The delivery queue: one named queue of an engine's queue table, the table the
 * `queue-sql` family keeps its messages in. A delivery is a row whose message id is
 * the notification's id and whose group is the delivery's ordering key, so the
 * queue's rules hold here as there: an id is stored once, and only the oldest
 * unsettled delivery of each key is claimable. Every instant is the caller's,
 * bound in the table's own storage form, so a shifted clock moves a delivery too.
 */
export class DeliveryQueue {
  constructor(
    private readonly table: string,
    private readonly c: Quoted<typeof DELIVERY_COLUMNS>,
    private readonly schema: DeliverySchema,
    /** The queue's durable name; never an identifier a `QueueSql.Queue` may carry. */
    private readonly name: string,
  ) {}

  private instant(ms: number): SqlFragments {
    const timestamp = celTimestampFromMillis(ms);
    if (!isCelTimestamp(timestamp)) throw new RangeError(`The instant ${ms} is outside a timestamp's range.`);
    return this.schema.instantParameter(timestamp);
  }

  async enqueue(runner: StatementRunner, items: readonly DeliveryRequest[]): Promise<("stored" | "duplicate")[]> {
    const c = this.c;
    const outcomes: ("stored" | "duplicate")[] = items.map(() => "duplicate");
    const firstOf = new Map<string, number>();
    items.forEach((item, index) => {
      if (!firstOf.has(item.id)) firstOf.set(item.id, index);
    });
    for (const chunk of chunked([...firstOf.values()], INSERT_CHUNK)) {
      const statement = new SqlFragments().text(
        `INSERT INTO ${this.table} (${c.queueName}, ${c.messageId}, ${c.groupKey}, ${c.state}, ${c.body}, ${c.digest}, ` +
          `${c.envelopeGeneration}, ${c.attempts}, ${c.enqueuedAt}, ${c.visibleAt}, ${c.cancelRequested}) VALUES `,
      );
      chunk.forEach((at, index) => {
        const item = items[at]!;
        if (index > 0) statement.text(", ");
        statement
          .text("(")
          .value(this.name)
          .text(", ")
          .value(item.id)
          .text(", ")
          .value(item.orderingKey)
          .text(", 'pending', '', '', 0, 0, ")
          .append(this.instant(item.enqueuedAt))
          .text(", ")
          .append(this.instant(item.visibleAt))
          .text(", 0)");
      });
      statement.text(` ON CONFLICT (${c.queueName}, ${c.messageId}) DO NOTHING RETURNING ${c.messageId} AS message_id`);
      const stored = new Set((await runner.run<{ message_id: string }>(statement)).rows.map((row) => row.message_id));
      for (const at of chunk) if (stored.has(items[at]!.id)) outcomes[at] = "stored";
    }
    return outcomes;
  }

  /**
   * Claims up to `limit` heads in one statement: the oldest delivery of a key, when
   * it is pending and visible or running under an expired lease. A row another
   * transaction holds is passed over, and a claim of a key's head leaves its later
   * deliveries behind it, so one key is handed out one at a time, in order.
   */
  async claim(runner: StatementRunner, request: LeaseRequest): Promise<ClaimedDelivery[]> {
    const c = this.c;
    const batch = `${request.owner}:${randomUUID()}`;
    const now = this.instant(request.now);
    const statement = new SqlFragments()
      .text(
        `UPDATE ${this.table} SET ${c.state} = 'running', ${c.attempts} = ${c.attempts} + 1, ` +
          `${c.claimToken} = CAST(`,
      )
      .value(batch)
      .text(` AS text) || ':' || ${c.messageId}, ${c.leaseUntil} = `)
      .append(this.instant(request.now + request.leaseMs))
      .text(` WHERE ${c.seq} IN (SELECT m.${c.seq} FROM ${this.table} AS m WHERE m.${c.queueName} = `)
      .value(this.name)
      .text(` AND ((m.${c.state} = 'pending' AND m.${c.visibleAt} <= `)
      .append(now)
      .text(`) OR (m.${c.state} = 'running' AND m.${c.leaseUntil} <= `)
      .append(now)
      .text(
        `)) AND NOT EXISTS (SELECT 1 FROM ${this.table} AS o WHERE o.${c.queueName} = m.${c.queueName} ` +
          `AND o.${c.groupKey} = m.${c.groupKey} AND (o.${c.enqueuedAt} < m.${c.enqueuedAt} OR ` +
          `(o.${c.enqueuedAt} = m.${c.enqueuedAt} AND o.${c.messageId} < m.${c.messageId}))) ` +
          `ORDER BY m.${c.enqueuedAt}, m.${c.messageId} LIMIT `,
      )
      .value(request.limit)
      .text(` ${this.schema.skipLockedClause()}) RETURNING ${c.messageId} AS id, ${c.groupKey} AS ordering_key, ` +
        `${c.claimToken} AS claim, ${c.attempts} AS attempt`);
    const result = await runner.run<{ id: string; ordering_key: string; claim: string; attempt: unknown }>(statement);
    return result.rows.map((row) => ({
      id: row.id,
      orderingKey: row.ordering_key,
      claim: row.claim,
      attempt: Number(row.attempt),
    }));
  }

  /** Removes the delivery a held claim names, or answers `lost` when the claim is no longer its. */
  async settle(runner: StatementRunner, claim: string): Promise<"settled" | "lost"> {
    const c = this.c;
    const result = await runner.run(
      new SqlFragments()
        .text(`DELETE FROM ${this.table} WHERE ${c.queueName} = `)
        .value(this.name)
        .text(` AND ${c.claimToken} = `)
        .value(claim)
        .text(` AND ${c.state} = 'running' RETURNING ${c.messageId} AS id`),
    );
    return result.rows.length > 0 ? "settled" : "lost";
  }

  async release(runner: StatementRunner, claim: string, visibleAt: number): Promise<"settled" | "lost"> {
    const c = this.c;
    const result = await runner.run(
      new SqlFragments()
        .text(`UPDATE ${this.table} SET ${c.state} = 'pending', ${c.claimToken} = NULL, ${c.leaseUntil} = NULL, ${c.visibleAt} = `)
        .append(this.instant(visibleAt))
        .text(` WHERE ${c.queueName} = `)
        .value(this.name)
        .text(` AND ${c.claimToken} = `)
        .value(claim)
        .text(` AND ${c.state} = 'running' RETURNING ${c.messageId} AS id`),
    );
    return result.rows.length > 0 ? "settled" : "lost";
  }

  /** The earliest instant a pending delivery becomes visible or a running one's lease ends. */
  async nextDueAt(runner: StatementRunner): Promise<number | undefined> {
    const c = this.c;
    const due: number[] = [];
    for (const [state, column] of [["pending", c.visibleAt], ["running", c.leaseUntil]] as const) {
      const result = await runner.run<{ at: unknown }>(
        new SqlFragments()
          .text(`SELECT ${column} AS at FROM ${this.table} WHERE ${c.queueName} = `)
          .value(this.name)
          .text(` AND ${c.state} = '${state}' ORDER BY ${column} LIMIT 1`),
      );
      const row = result.rows[0];
      if (row) due.push(readTimestampColumn(row.at).getTime());
    }
    return due.length > 0 ? Math.min(...due) : undefined;
  }
}

