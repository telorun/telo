import { readInt64Column } from "@telorun/sql";
import type { StoredAlert, StoredGroup, StoredNotification, StoredSilence } from "@telorun/alerting";

/** A millisecond instant column: a number, a bigint or decimal text, by driver. */
export function readMs(value: unknown): number {
  return Number(readInt64Column(value));
}

export function readMsOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : readMs(value);
}

export function jsonText(value: unknown): string {
  return JSON.stringify(value);
}

function readJson<T>(value: unknown, what: string): T {
  if (typeof value !== "string") throw new Error(`Expected JSON text in ${what}, got ${typeof value}.`);
  return JSON.parse(value) as T;
}

type Row = Record<string, unknown>;

export function alertFromRow(row: Row): StoredAlert {
  return {
    id: row.id as string,
    fingerprint: row.fingerprint as string,
    labels: readJson(row.labels, "alert labels"),
    annotations: readJson(row.annotations, "alert annotations"),
    generatorURL: row.generator_url as string,
    startsAt: readMs(row.starts_at),
    endsAt: readMs(row.ends_at),
    updatedAt: readMs(row.updated_at),
    resolvedAt: readMsOrNull(row.resolved_at),
    acknowledgement: row.acknowledgement === null ? null : readJson(row.acknowledgement, "alert acknowledgement"),
    groups: readJson(row.group_ids, "alert groups"),
  };
}

export function alertValues(alert: StoredAlert): unknown[] {
  return [
    alert.id,
    alert.fingerprint,
    jsonText(alert.labels),
    jsonText(alert.annotations),
    alert.generatorURL,
    alert.startsAt,
    alert.endsAt,
    alert.updatedAt,
    alert.resolvedAt,
    alert.acknowledgement === null ? null : jsonText(alert.acknowledgement),
    jsonText(alert.groups),
  ];
}

export function groupFromRow(row: Row): StoredGroup {
  const owner = row.lease_owner;
  return {
    id: row.id as string,
    route: row.route as string,
    labels: readJson(row.labels, "group labels"),
    receiver: row.receiver as string,
    createdAt: readMs(row.created_at),
    dueAt: readMs(row.due_at),
    lastFlushAt: readMsOrNull(row.last_flush_at),
    flushes: Number(readInt64Column(row.flushes)),
    lease:
      owner === null || owner === undefined
        ? null
        : { owner: owner as string, token: Number(readInt64Column(row.lease_token)), expiresAt: readMs(row.lease_expires_at) },
    state: readJson(row.state, "group state"),
  };
}

export function groupValues(group: StoredGroup): unknown[] {
  return [
    group.id,
    group.route,
    jsonText(group.labels),
    group.receiver,
    group.createdAt,
    group.dueAt,
    group.lastFlushAt,
    group.flushes,
    group.lease?.owner ?? null,
    group.lease?.token ?? null,
    group.lease?.expiresAt ?? null,
    jsonText(group.state),
  ];
}

export function silenceFromRow(row: Row): StoredSilence {
  return {
    id: row.id as string,
    matchers: readJson(row.matchers, "silence matchers"),
    startsAt: readMs(row.starts_at),
    endsAt: readMs(row.ends_at),
    createdBy: row.created_by as string,
    comment: row.comment as string,
    createdAt: readMs(row.created_at),
    updatedAt: readMs(row.updated_at),
    endAnnounced: Number(readInt64Column(row.end_announced)) !== 0,
  };
}

export function silenceValues(silence: StoredSilence): unknown[] {
  return [
    silence.id,
    jsonText(silence.matchers),
    silence.startsAt,
    silence.endsAt,
    silence.createdBy,
    silence.comment,
    silence.createdAt,
    silence.updatedAt,
    silence.endAnnounced ? 1 : 0,
  ];
}

export function notificationFromRow(row: Row): StoredNotification {
  return {
    id: row.id as string,
    group: row.group_id as string,
    receiver: row.receiver as string,
    integration: row.integration as string,
    status: row.status as StoredNotification["status"],
    payload: readJson(row.payload, "notification payload"),
    state: row.state as StoredNotification["state"],
    attempts: Number(readInt64Column(row.attempts)),
    lastError: row.last_error === null ? null : readJson(row.last_error, "notification error"),
    createdAt: readMs(row.created_at),
    updatedAt: readMs(row.updated_at),
    sentAt: readMsOrNull(row.sent_at),
  };
}

export function notificationValues(n: StoredNotification): unknown[] {
  return [
    n.id,
    n.group,
    n.receiver,
    n.integration,
    n.status,
    jsonText(n.payload),
    n.state,
    n.attempts,
    n.lastError === null ? null : jsonText(n.lastError),
    n.createdAt,
    n.updatedAt,
    n.sentAt,
  ];
}
