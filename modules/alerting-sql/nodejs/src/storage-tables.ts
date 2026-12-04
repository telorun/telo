import type { DeclaredTable, SqlDialect } from "@telorun/sql";

/**
 * The four tables of an alert store and the queue table its deliveries ride.
 * Every column of the four is internal: the engine table kinds declare them under
 * `internalColumns`, so no row contract sees them, and the layout changes only
 * with this module and the engine Schema's migrations. Instants are milliseconds
 * since the Unix epoch in `bigint` / `integer` columns; maps and lists are JSON
 * text.
 */
export const ALERT_COLUMNS = {
  id: "id",
  fingerprint: "fingerprint",
  labels: "labels",
  annotations: "annotations",
  generatorUrl: "generator_url",
  startsAt: "starts_at",
  endsAt: "ends_at",
  updatedAt: "updated_at",
  resolvedAt: "resolved_at",
  acknowledgement: "acknowledgement",
  groupIds: "group_ids",
} as const;

export const GROUP_COLUMNS = {
  id: "id",
  route: "route",
  labels: "labels",
  receiver: "receiver",
  createdAt: "created_at",
  dueAt: "due_at",
  lastFlushAt: "last_flush_at",
  flushes: "flushes",
  leaseOwner: "lease_owner",
  leaseToken: "lease_token",
  leaseExpiresAt: "lease_expires_at",
  state: "state",
} as const;

export const SILENCE_COLUMNS = {
  id: "id",
  matchers: "matchers",
  startsAt: "starts_at",
  endsAt: "ends_at",
  createdBy: "created_by",
  comment: "comment",
  createdAt: "created_at",
  updatedAt: "updated_at",
  endAnnounced: "end_announced",
} as const;

export const NOTIFICATION_COLUMNS = {
  id: "id",
  groupId: "group_id",
  receiver: "receiver",
  integration: "integration",
  status: "status",
  payload: "payload",
  state: "state",
  attempts: "attempts",
  lastError: "last_error",
  createdAt: "created_at",
  updatedAt: "updated_at",
  sentAt: "sent_at",
} as const;

/** The columns of an engine's queue table that a delivery uses. */
export const DELIVERY_COLUMNS = {
  seq: "seq",
  queueName: "queue_name",
  messageId: "message_id",
  groupKey: "group_key",
  state: "state",
  body: "body",
  digest: "digest",
  envelopeGeneration: "envelope_generation",
  attempts: "attempts",
  enqueuedAt: "enqueued_at",
  visibleAt: "visible_at",
  leaseUntil: "lease_until",
  claimToken: "claim_token",
  cancelRequested: "cancel_requested",
} as const;

export type Quoted<C extends Record<string, string>> = { readonly [K in keyof C]: string };

/** A table resource as every engine's `Table` kind exposes it. */
export interface DeclaredTableHolder {
  readonly declaration: DeclaredTable;
}

export function isDeclaredTable(value: unknown): value is DeclaredTableHolder {
  const declaration = (value as DeclaredTableHolder | undefined)?.declaration;
  return !!declaration && typeof declaration.name === "string" && Array.isArray(declaration.columns);
}

/** The columns of a table declared with an engine module's own kind, quoted in the connection's dialect. */
export function quotedColumns<C extends Record<string, string>>(
  describe: string,
  slot: string,
  table: DeclaredTable,
  dialect: SqlDialect,
  columns: C,
  kindHint: string,
): Quoted<C> {
  const missing = Object.values(columns).filter((column) => !table.internalColumns.includes(column));
  if (missing.length > 0) {
    throw new Error(
      `${describe}: table '${table.name}' (${slot}) has no internal column ${missing
        .map((column) => `'${column}'`)
        .join(", ")}. Declare it with ${kindHint}.`,
    );
  }
  const quoted: Record<string, string> = {};
  for (const [key, column] of Object.entries(columns)) quoted[key] = dialect.quoteIdentifier(column);
  return quoted as Quoted<C>;
}
