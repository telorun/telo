import { readInt64Column } from "@telorun/sql";
import type { GroupVersion, SeriesKey, SeriesState, StoredGroup } from "@telorun/alert-rules";

type Row = Record<string, unknown>;

function readDoc<T>(value: unknown, what: string): T {
  if (typeof value !== "string") throw new Error(`Expected JSON text in ${what}, got ${typeof value}.`);
  return JSON.parse(value) as T;
}

/** A group is its row's `doc` — everything but the lease — with the lease read from its columns. */
export function groupFromRow(row: Row): StoredGroup {
  const group = readDoc<Omit<StoredGroup, "lease">>(row.doc, "group");
  const owner = row.lease_owner;
  const lease =
    owner === null || owner === undefined
      ? null
      : { owner: owner as string, token: Number(readInt64Column(row.lease_token)), expiresAt: Number(readInt64Column(row.lease_expires_at)) };
  return { ...group, lease };
}

export function groupValues(group: StoredGroup): unknown[] {
  const { lease, ...doc } = group;
  return [group.id, "group", group.id, group.name, group.version, group.dueAt, lease?.owner ?? null, lease?.token ?? null, lease?.expiresAt ?? null, JSON.stringify(doc)];
}

export function versionId(group: string, version: number): string {
  return `${group}@${version}`;
}

export function versionFromRow(row: Row): GroupVersion {
  return readDoc<GroupVersion>(row.doc, "group version");
}

export function versionValues(v: GroupVersion): unknown[] {
  return [versionId(v.group, v.version), "version", v.group, null, v.version, null, null, null, null, JSON.stringify(v)];
}

export function seriesId(key: SeriesKey): string {
  return JSON.stringify([key.group, key.rule, key.fingerprint]);
}

export function seriesFromRow(row: Row): SeriesState {
  return readDoc<SeriesState>(row.doc, "series state");
}

export function seriesValues(s: SeriesState): unknown[] {
  return [seriesId(s), s.group, s.rule, s.fingerprint, JSON.stringify(s)];
}
