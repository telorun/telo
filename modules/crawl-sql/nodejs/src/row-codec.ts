import { celTimestampFromMillis, isCelTimestamp, timestampMillis, type CelTimestamp } from "@telorun/sdk";
import { readInt64Column, readTimestampColumn } from "@telorun/sql";
import type {
  Actor,
  FileLink,
  JsonValue,
  RequestKind,
  RequestState,
  RunCounts,
  RunOutcome,
  RunRecord,
  StoredCatalog,
  StoredFile,
  StoredRequest,
  StoredRevision,
  StoredSite,
} from "@telorun/crawl";
import { COLUMNS } from "./site-table.js";

/** A row as the driver answers it, keyed by raw column name. */
export type Row = Record<string, unknown>;

/** Every count column of a run row, by the count's name. */
export const COUNT_COLUMNS: { readonly [K in keyof RunCounts]: string } = {
  handled: COLUMNS.handled,
  unchanged: COLUMNS.unchanged,
  extractionFailed: COLUMNS.extractionFailed,
  identified: COLUMNS.identified,
  redirected: COLUMNS.redirected,
  httpError: COLUMNS.httpError,
  failed: COLUMNS.failed,
  disallowed: COLUMNS.disallowed,
  limited: COLUMNS.limited,
  skipped: COLUMNS.skipped,
  sitemaps: COLUMNS.sitemaps,
  extracted: COLUMNS.extracted,
  filterLimited: COLUMNS.filterLimited,
  linksFollowed: COLUMNS.linksFollowed,
  filterCalls: COLUMNS.filterCalls,
  filterCacheHits: COLUMNS.filterCacheHits,
  newFiles: COLUMNS.newFiles,
};

export function instant(value: unknown): CelTimestamp {
  const timestamp = celTimestampFromMillis(readTimestampColumn(value).getTime());
  if (!isCelTimestamp(timestamp)) throw new RangeError(`A stored instant is outside a timestamp's range.`);
  return timestamp;
}

export function instantOrNull(value: unknown): CelTimestamp | null {
  return value === null || value === undefined ? null : instant(value);
}

export function integer(value: unknown): number {
  return Number(readInt64Column(value));
}

export function integerOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : integer(value);
}

export function flag(value: unknown): boolean {
  return value !== null && value !== undefined && integer(value) === 1;
}

export function text(value: unknown): string {
  if (typeof value !== "string") throw new Error(`Expected a text column value, got ${String(value)} (${typeof value}).`);
  return value;
}

export function textOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : text(value);
}

export function json(value: unknown): JsonValue {
  return JSON.parse(text(value)) as JsonValue;
}

export function jsonOrNull(value: unknown): JsonValue | null {
  return value === null || value === undefined ? null : json(value);
}

function actor(kind: unknown, id: unknown): Actor {
  const read = text(kind);
  if (read !== "user" && read !== "system") throw new Error(`A stored actor kind is '${read}', not user or system.`);
  return { kind: read, id: text(id) };
}

export function siteFromRow(row: Row, observedAt: CelTimestamp): StoredSite {
  const c = COLUMNS;
  const declaredUntil = instantOrNull(row[c.declaredUntil]);
  return {
    id: text(row[c.publicId]),
    crawler: text(row[c.crawler]),
    name: text(row[c.name]),
    enabled: flag(row[c.enabled]),
    declaredUntil,
    declared: declaredUntil !== null && timestampMillis(declaredUntil) > timestampMillis(observedAt),
    activeRevision: integerOrNull(row[c.activeRevision]),
    latestRevision: integer(row[c.latestRevision]),
    dueAt: instantOrNull(row[c.dueAt]),
    claim:
      row[c.claimOwner] === null || row[c.claimOwner] === undefined
        ? null
        : { owner: text(row[c.claimOwner]), token: integer(row[c.claimToken]), until: instant(row[c.claimUntil]) },
    run:
      row[c.runId] === null || row[c.runId] === undefined
        ? null
        : {
            id: text(row[c.runId]),
            revision: integerOrNull(row[c.revision]),
            startedAt: instant(row[c.startedAt]),
            seeded: flag(row[c.runSeeded]),
            unpreparedAt: instantOrNull(row[c.runUnpreparedAt]),
          },
    probeUntil: instantOrNull(row[c.probeUntil]),
    createdAt: instant(row[c.createdAt]),
    createdBy: actor(row[c.createdByKind], row[c.createdById]),
    updatedAt: instant(row[c.updatedAt]),
    updatedBy: actor(row[c.updatedByKind], row[c.updatedById]),
    observedAt,
  };
}

export function revisionFromRow(row: Row): StoredRevision {
  const c = COLUMNS;
  return {
    site: text(row[c.siteId]),
    revision: integer(row[c.revision]),
    digest: text(row[c.digest]),
    document: json(row[c.doc]),
    savedAt: instant(row[c.createdAt]),
    savedBy: actor(row[c.createdByKind], row[c.createdById]),
  };
}

export function countsFromRow(row: Row): RunCounts {
  const counts = {} as RunCounts;
  for (const [name, column] of Object.entries(COUNT_COLUMNS) as [keyof RunCounts, string][]) counts[name] = integer(row[column]);
  return counts;
}

export function runFromRow(row: Row): RunRecord {
  const c = COLUMNS;
  const running = text(row[c.state]) === "running";
  const outcome = textOrNull(row[c.outcome]);
  if (outcome !== null && outcome !== "completed" && outcome !== "abandoned") throw new Error(`A stored run outcome is '${outcome}'.`);
  return {
    id: text(row[c.publicId]),
    site: text(row[c.siteId]),
    revision: integerOrNull(row[c.revision]),
    state: running ? "running" : "finished",
    outcome: outcome as RunOutcome | null,
    reason: textOrNull(row[c.reason]),
    startedAt: instant(row[c.startedAt]),
    finishedAt: instantOrNull(row[c.finishedAt]),
    counts: running ? null : countsFromRow(row),
  };
}

export function fileFromRow(row: Row): StoredFile {
  const c = COLUMNS;
  const doc = json(row[c.doc]) as { link: FileLink | null };
  return {
    site: text(row[c.siteId]),
    urlKey: text(row[c.urlKey]),
    url: text(row[c.url]),
    mediaType: text(row[c.mediaType]),
    size: integerOrNull(row[c.size]),
    fileName: textOrNull(row[c.fileName]),
    lastModified: instantOrNull(row[c.lastModified]),
    etag: textOrNull(row[c.etag]),
    referrer: textOrNull(row[c.referrer]),
    link: doc.link,
    firstSeenAt: instant(row[c.firstSeenAt]),
    lastSeenAt: instant(row[c.lastSeenAt]),
    lastRun: text(row[c.runId]),
    firstRun: text(row[c.firstRunId]),
    changedAt: instant(row[c.changedAt]),
    goneAt: instantOrNull(row[c.goneAt]),
  };
}

export function catalogFromRow(row: Row, observedAt: CelTimestamp): StoredCatalog {
  const c = COLUMNS;
  const expiresAt = instant(row[c.expiresAt]);
  return {
    crawler: text(row[c.crawler]),
    digest: text(row[c.digest]),
    document: json(row[c.doc]),
    firstPublishedAt: instant(row[c.createdAt]),
    publishedAt: instant(row[c.updatedAt]),
    expiresAt,
    live: timestampMillis(expiresAt) > timestampMillis(observedAt),
  };
}

const REQUEST_STATES: readonly RequestState[] = ["pending", "running", "completed", "failed"];

export function requestFromRow(row: Row): StoredRequest {
  const c = COLUMNS;
  const state = text(row[c.state]) as RequestState;
  if (!REQUEST_STATES.includes(state)) throw new Error(`A stored request state is '${state}'.`);
  return {
    kind: text(row[c.rowKind]) as RequestKind,
    id: text(row[c.publicId]),
    crawler: text(row[c.crawler]),
    name: textOrNull(row[c.name]),
    digest: text(row[c.digest]),
    input: json(row[c.doc]),
    state,
    actor: actor(row[c.createdByKind], row[c.createdById]),
    createdAt: instant(row[c.createdAt]),
    startedAt: instantOrNull(row[c.startedAt]),
    finishedAt: instantOrNull(row[c.finishedAt]),
    result: jsonOrNull(row[c.result]),
    failure: jsonOrNull(row[c.failure]),
    claim:
      row[c.claimOwner] === null || row[c.claimOwner] === undefined
        ? null
        : { owner: text(row[c.claimOwner]), token: integer(row[c.claimToken]), until: instant(row[c.claimUntil]) },
    expiresAt: instantOrNull(row[c.expiresAt]),
  };
}
