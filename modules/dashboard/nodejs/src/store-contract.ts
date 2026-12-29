import type { InvokeContext, TextRecord } from "@telorun/sdk";

/**
 * What a `Dashboards.Store` implements — normative in `docs/store-contract.md`.
 * A store keeps dashboards and answers outcomes; every rule about permission,
 * documents, codes and time is the catalog's, so two backends cannot disagree.
 * It reads no clock: every instant arrives in a request, in milliseconds since
 * the epoch. It is recognised by its methods (`isDashboardStore`) alone.
 */
export interface DashboardStore {
  /** A live dashboard with one of its versions, the current one unless `version` names another, read in one statement. */
  readDashboard(request: { name: string; version?: number }, ctx?: InvokeContext): Promise<ReadDashboardOutcome>;
  /** The text of one version of a live dashboard, exactly as it was saved. */
  readDocument(request: { name: string; version: number }, ctx?: InvokeContext): Promise<{ outcome: "found"; document: string } | { outcome: "absent" }>;
  /** Live dashboards by name in code-point order, those after `after`; `more` when others follow. */
  listDashboards(request: { after?: string; limit: number }, ctx?: InvokeContext): Promise<{ dashboards: readonly StoredDashboard[]; more: boolean }>;
  /** A live dashboard's versions, newest first, those before `before`; none for a name with no live dashboard. */
  listVersions(request: { name: string; before?: number; limit: number }, ctx?: InvokeContext): Promise<{ versions: readonly StoredVersion[]; more: boolean }>;
  /** Compares and writes a version in one atomic change. */
  saveVersion(request: SaveVersionRequest, ctx?: InvokeContext): Promise<SaveVersionOutcome>;
  /** Deletes a dashboard's versions and everything but its name and last number, in one atomic change. */
  removeDashboard(request: RemoveDashboardRequest, ctx?: InvokeContext): Promise<RemoveDashboardOutcome>;
}

/** Who saved a version or owns a dashboard; everywhere it stands, null is nobody signed in. */
export interface Actor {
  kind: "user" | "system";
  issuer: string | null;
  id: string;
}

export interface StoredDashboard {
  name: string;
  /** The current version. */
  version: number;
  digest: string;
  /** The text whole, as it was saved; a store never reads into it. */
  title: TextRecord;
  tags: readonly string[];
  owner: Actor | null;
}

export interface StoredVersion {
  version: number;
  digest: string;
  savedAt: number;
  actor: Actor | null;
}

export type ReadDashboardOutcome =
  /** `version` is null where the dashboard has none of the number asked for. */
  { outcome: "found"; dashboard: StoredDashboard; version: StoredVersion | null } | { outcome: "absent" };

export interface SaveVersionRequest {
  name: string;
  /** The current version the save replaces; null to create. */
  expectedVersion: number | null;
  digest: string;
  document: string;
  title: TextRecord;
  tags: readonly string[];
  /** Who saves; the owner too where the save creates the dashboard. */
  actor: Actor | null;
  at: number;
}

export type SaveVersionOutcome =
  | { outcome: "saved"; version: number }
  /** The current version has this digest already, whatever `expectedVersion` says. */
  | { outcome: "unchanged"; version: number }
  /** `current` is null where there is no live dashboard of that name. */
  | { outcome: "conflict"; current: number | null };

export interface RemoveDashboardRequest {
  name: string;
  expectedVersion: number;
  actor: Actor | null;
  at: number;
}

export type RemoveDashboardOutcome = { outcome: "removed"; version: number } | { outcome: "conflict"; current: number } | { outcome: "absent" };

const METHODS = ["readDashboard", "readDocument", "listDashboards", "listVersions", "saveVersion", "removeDashboard"] as const;

/** A dashboard store is recognised by its methods, never by a class. */
export function isDashboardStore(value: unknown): value is DashboardStore {
  if (typeof value !== "object" || value === null) return false;
  return METHODS.every((method) => typeof (value as Record<string, unknown>)[method] === "function");
}
