import type { InvokeContext, ZoneEntry } from "@telorun/sdk";
import type { Actor, Matcher } from "./store-contract.js";

/**
 * The manager contract (normative: `docs/store-contract.md`, "The manager seam") —
 * what an `Alerting.Manager` implements so the operation kinds can drive it, whether
 * it keeps alerts in a store of this application or reaches a remote alert manager.
 *
 * A manager answers data or an outcome, never a code: the operations own every
 * error code. Instants are milliseconds since the Unix epoch.
 */
export interface AlertingManager {
  postAlerts(alerts: readonly PostedAlert[], session: ManagerSession): Promise<PostedAlertOutcome[]>;
  listAlerts(query: AlertListQuery, session: ManagerSession): Promise<AlertView[]>;
  listAlertGroups(query: GroupListQuery, session: ManagerSession): Promise<AlertGroupView[]>;
  createSilence(silence: SilenceRequest, session: ManagerSession): Promise<{ status: "created"; id: string } | { status: "invalid"; reason: string }>;
  expireSilence(id: string, session: ManagerSession): Promise<{ status: "expired" } | { status: "notFound" }>;
  listSilences(query: SilenceListQuery, session: ManagerSession): Promise<SilenceView[]>;
  acknowledge(request: AcknowledgementRequest, session: ManagerSession): Promise<AcknowledgementOutcome>;
  unacknowledge(request: AcknowledgementRequest, session: ManagerSession): Promise<AcknowledgementOutcome>;
  /** The names of the receivers the manager routes to; a manager that cannot tell leaves it out. */
  listReceivers?(session: ManagerSession): Promise<string[]>;
}

/**
 * The call a manager method serves. `now` is the caller's clock. A manager that
 * changes state of this application runs the change inside `zone` with `ctx` and
 * calls `announce` once per change from inside that transaction, so a failing
 * handler rolls the change back; a remote manager announces nothing.
 */
export interface ManagerSession {
  now: number;
  ctx?: InvokeContext;
  zone?: ZoneEntry;
  announce?: (event: AlertingEvent) => Promise<void>;
}

/** One change, named by the camelCase of its event. Payload instants are milliseconds. */
export type AlertingEvent =
  | { type: "alertFired"; payload: { alert: string; fingerprint: string; labels: Record<string, string>; annotations: Record<string, string>; startsAt: number } }
  | { type: "alertResolved"; payload: { alert: string; fingerprint: string; labels: Record<string, string>; startsAt: number; endsAt: number; reason: "posted" | "ended" } }
  | { type: "alertAcknowledged"; payload: { alert: string; fingerprint: string; labels: Record<string, string>; actor: Actor; comment: string | null; at: number } }
  | { type: "silenceCreated"; payload: { silence: string; matchers: Matcher[]; startsAt: number; endsAt: number; createdBy: string; comment: string } }
  | { type: "silenceExpired"; payload: { silence: string; matchers: Matcher[]; endsAt: number; reason: "requested" | "ended" } }
  | { type: "notificationSent"; payload: NotificationEventPayload }
  | { type: "notificationFailed"; payload: NotificationEventPayload & { error: { code: string; message: string }; retrying: boolean } }
  | { type: "alertsPurged"; payload: { alerts: number; silences: number; notifications: number } };

export interface NotificationEventPayload {
  notification: string;
  group: string;
  receiver: string;
  integration: string;
  status: "firing" | "resolved" | "acknowledged";
  attempt: number;
}

export interface PostedAlert {
  labels: Record<string, string>;
  annotations?: Record<string, string>;
  startsAt?: number;
  endsAt?: number;
  generatorURL?: string;
}

export interface PostedAlertOutcome {
  id: string;
  fingerprint: string;
  status: "firing" | "resolved";
}

export interface AlertListQuery {
  filter: readonly Matcher[];
  /** Include alerts that fire and are neither silenced nor inhibited. */
  active: boolean;
  silenced: boolean;
  inhibited: boolean;
  /** Include resolved alerts still kept. */
  resolved: boolean;
  receiver?: string;
}

export interface GroupListQuery {
  filter: readonly Matcher[];
  receiver?: string;
}

export interface AlertView {
  id: string;
  fingerprint: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: number;
  endsAt: number;
  updatedAt: number;
  generatorURL: string;
  receivers: string[];
  status: {
    state: "active" | "suppressed" | "resolved";
    silencedBy: string[];
    inhibitedBy: string[];
    acknowledged: { actor: Actor; comment: string | null; at: number } | null;
  };
}

export interface AlertGroupView {
  id: string;
  labels: Record<string, string>;
  receiver: string;
  alerts: AlertView[];
}

export interface SilenceRequest {
  matchers: readonly Matcher[];
  startsAt?: number;
  endsAt: number;
  createdBy: string;
  comment: string;
}

export interface SilenceListQuery {
  filter: readonly Matcher[];
}

export interface SilenceView {
  id: string;
  matchers: Matcher[];
  startsAt: number;
  endsAt: number;
  createdBy: string;
  comment: string;
  updatedAt: number;
  status: { state: "pending" | "active" | "expired" };
}

/** Exactly one of `alert` and `matchers`. */
export interface AcknowledgementRequest {
  alert?: string;
  matchers?: readonly Matcher[];
  actor: Actor;
  comment?: string;
}

export type AcknowledgementOutcome =
  | { status: "done"; alerts: string[] }
  /** `alert` names no firing alert. */
  | { status: "notFound" }
  /** The manager cannot acknowledge (a remote manager without the endpoints). */
  | { status: "unsupported" };

export interface NotificationListQuery {
  group?: string;
  receiver?: string;
  limit: number;
  cursor?: string;
}

export interface NotificationView {
  id: string;
  group: string;
  receiver: string;
  integration: string;
  status: "firing" | "resolved" | "acknowledged";
  alerts: string[];
  state: "pending" | "sent" | "failed";
  attempts: number;
  lastError: { code: string; message: string } | null;
  createdAt: number;
  updatedAt: number;
  sentAt: number | null;
}

/** A manager that keeps a notification log: an `Alerting.StoredManager`. */
export interface NotificationLog {
  listNotifications(query: NotificationListQuery, session: ManagerSession): Promise<{ notifications: NotificationView[]; next?: string } | { status: "cursorInvalid" }>;
}

export function isAlertingManager(value: unknown): value is AlertingManager {
  if (value === null || typeof value !== "object") return false;
  const m = value as AlertingManager;
  return (
    typeof m.postAlerts === "function" &&
    typeof m.listAlerts === "function" &&
    typeof m.listAlertGroups === "function" &&
    typeof m.createSilence === "function" &&
    typeof m.expireSilence === "function" &&
    typeof m.listSilences === "function" &&
    typeof m.acknowledge === "function" &&
    typeof m.unacknowledge === "function"
  );
}

export function hasNotificationLog(value: unknown): value is AlertingManager & NotificationLog {
  return isAlertingManager(value) && typeof (value as unknown as NotificationLog).listNotifications === "function";
}

export const ALERT_NOT_FOUND = "ALERT_NOT_FOUND";
export const SILENCE_NOT_FOUND = "SILENCE_NOT_FOUND";
export const SILENCE_INVALID = "SILENCE_INVALID";
export const ACKNOWLEDGEMENT_UNSUPPORTED = "ACKNOWLEDGEMENT_UNSUPPORTED";
