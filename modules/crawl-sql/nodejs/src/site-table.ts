import type { DeclaredTable, SqlDialect } from "@telorun/sql";

/**
 * The one table of a site store. Every column is internal: the engine table
 * kinds declare them under `internalColumns`, so no row contract sees them.
 * Rows of every kind share the table, told apart by `row_kind`; a column a kind
 * does not use is null on its rows.
 */
export const COLUMNS = {
  id: "id",
  rowKind: "row_kind",
  crawler: "crawler",
  siteId: "site_id",
  publicId: "public_id",
  name: "name",
  revision: "revision",
  digest: "digest",
  runId: "run_id",
  firstRunId: "first_run_id",
  urlKey: "url_key",
  attempt: "attempt",
  enabled: "enabled",
  declaredUntil: "declared_until",
  activeRevision: "active_revision",
  latestRevision: "latest_revision",
  dueAt: "due_at",
  claimOwner: "claim_owner",
  claimToken: "claim_token",
  claimUntil: "claim_until",
  runSeeded: "run_seeded",
  runUnpreparedAt: "run_unprepared_at",
  probeUntil: "probe_until",
  state: "state",
  outcome: "outcome",
  reason: "reason",
  startedAt: "started_at",
  finishedAt: "finished_at",
  expiresAt: "expires_at",
  createdAt: "created_at",
  createdByKind: "created_by_kind",
  createdById: "created_by_id",
  updatedAt: "updated_at",
  updatedByKind: "updated_by_kind",
  updatedById: "updated_by_id",
  handled: "handled",
  unchanged: "unchanged",
  extractionFailed: "extraction_failed",
  identified: "identified",
  redirected: "redirected",
  httpError: "http_error",
  failed: "failed",
  disallowed: "disallowed",
  limited: "limited",
  skipped: "skipped",
  sitemaps: "sitemaps",
  extracted: "extracted",
  filterLimited: "filter_limited",
  linksFollowed: "links_followed",
  filterCalls: "filter_calls",
  fetchesTaken: "fetches_taken",
  filterCallsTaken: "filter_calls_taken",
  filterCacheHits: "filter_cache_hits",
  newFiles: "new_files",
  url: "url",
  referrer: "referrer",
  linkText: "link_text",
  pageType: "page_type",
  field: "field",
  handler: "handler",
  status: "status",
  causeCode: "cause_code",
  code: "code",
  pages: "pages",
  mediaType: "media_type",
  size: "size",
  fileName: "file_name",
  lastModified: "last_modified",
  etag: "etag",
  firstSeenAt: "first_seen_at",
  lastSeenAt: "last_seen_at",
  changedAt: "changed_at",
  goneAt: "gone_at",
  doc: "doc",
  data: "data",
  message: "message",
  result: "result",
  failure: "failure",
} as const;

export type ColumnKey = keyof typeof COLUMNS;
export type Columns = { readonly [K in ColumnKey]: string };

/** A table resource as every engine's `Table` kind exposes it. */
export interface DeclaredTableHolder {
  readonly declaration: DeclaredTable;
}

export function isDeclaredTable(value: unknown): value is DeclaredTableHolder {
  const declaration = (value as DeclaredTableHolder | undefined)?.declaration;
  return !!declaration && typeof declaration.name === "string" && Array.isArray(declaration.columns);
}

/** The table's columns quoted in the connection's dialect; refuses a table missing any of them. */
export function siteTableColumns(describe: string, table: DeclaredTable, dialect: SqlDialect): Columns {
  const missing = Object.values(COLUMNS).filter((column) => !table.internalColumns.includes(column));
  if (missing.length > 0) {
    throw new Error(
      `${describe}: table '${table.name}' has no internal column ${missing.map((column) => `'${column}'`).join(", ")}. ` +
        `Declare it with the engine module's own site store table kind.`,
    );
  }
  const quoted: Record<string, string> = {};
  for (const [key, column] of Object.entries(COLUMNS)) quoted[key] = dialect.quoteIdentifier(column);
  return quoted as Columns;
}
