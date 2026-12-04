import type { InvokeContext, ZoneEntry } from "@telorun/sdk";

/**
 * The alerting store contract (normative: `docs/store-contract.md`).
 *
 * A store stores. Routing, grouping, inhibition, silencing, pacing, escalation,
 * every error code, every retry decision and every event are the manager's and
 * the dispatcher's, decided once for every backend. A method answers with data
 * or an outcome, never a code; a failure of the storage itself is thrown.
 *
 * Every instant is the CALLER's, in milliseconds since the Unix epoch: the
 * manager reads the kernel's clock once per operation and hands it down, so a
 * store reads no clock of its own and a shifted clock moves every decision.
 *
 * A store is recognised by its methods (`isAlertingStore`), never by having
 * imported this module.
 */
export interface AlertingStore {
  /** The store's retention, read once from its declaration (`storeSettingsOf`). */
  settings(): StoreSettings;
  /**
   * Runs `body` in one transaction and answers what it returns. A throw rolls back
   * every write `body` made through `tx`, deliveries included.
   *
   * `zone` is the zone the caller opened around the change (absent outside one).
   * A store whose writes ride a connection binds the transaction to it, so a
   * handler the caller announces from inside `body` — through the zone's context —
   * runs its own statements in the same transaction. A call made while a zone this
   * store bound is ambient in `ctx` joins that transaction instead of opening one.
   *
   * Transactions are serializable over the rows they read with `lock: true`: a
   * locked row read by one transaction is not read locked by another until the
   * first ends, which is what makes every announce happen once across replicas.
   */
  transaction<T>(zone: ZoneEntry | undefined, body: (tx: AlertingTransaction) => Promise<T>, ctx?: InvokeContext): Promise<T>;
}

/** What a store keeps past use, in milliseconds. */
export interface StoreSettings {
  /** How long a resolved alert that belongs to no group is kept. */
  resolvedAlertsMs: number;
  /** How long a silence is kept after it ends. */
  silencesMs: number;
  /** How long a notification log entry is kept after it was created. */
  notificationsMs: number;
}

/** One transaction's view of the store. Every write is visible to later reads in it. */
export interface AlertingTransaction {
  /** Alerts matching every given criterion; no criterion answers every alert. */
  alerts(query: AlertQuery): Promise<StoredAlert[]>;
  /** Inserts or replaces each alert by `id`. */
  putAlerts(alerts: readonly StoredAlert[]): Promise<void>;
  deleteAlerts(ids: readonly string[]): Promise<void>;

  /** Groups matching every given criterion; no criterion answers every group. */
  groups(query: GroupQuery): Promise<StoredGroup[]>;
  /** Inserts or replaces each group by `id`. */
  putGroups(groups: readonly StoredGroup[]): Promise<void>;
  deleteGroups(ids: readonly string[]): Promise<void>;
  /**
   * Leases up to `limit` groups whose `dueAt` is at or before `now` and whose lease
   * is absent or expired, oldest `dueAt` first: each gets `lease = { owner,
   * token: <its previous token> + 1, expiresAt: now + leaseMs }` and is answered
   * as leased. A row another transaction holds locked is passed over.
   */
  leaseGroups(request: LeaseRequest): Promise<StoredGroup[]>;

  silences(query: SilenceQuery): Promise<StoredSilence[]>;
  /** Inserts or replaces each silence by `id`. */
  putSilences(silences: readonly StoredSilence[]): Promise<void>;

  /** A page of log entries, newest `createdAt` first, ties by `id` descending. */
  notifications(query: NotificationQuery): Promise<StoredNotification[]>;
  /** Inserts or replaces each entry by `id`. */
  putNotifications(notifications: readonly StoredNotification[]): Promise<void>;

  /**
   * Adds each delivery under its `id`; an id already present is `duplicate` and
   * changes nothing. Answers one outcome per item, in order.
   */
  enqueueDeliveries(items: readonly DeliveryRequest[]): Promise<("stored" | "duplicate")[]>;
  /**
   * Claims up to `limit` deliveries visible at `now` — pending with `visibleAt` at or
   * before `now`, or claimed under a lease that expired — taking only the oldest
   * unsettled delivery of each `orderingKey` (`enqueuedAt`, then `id`), so a key's
   * deliveries are handed out one at a time in order. Each claim counts an attempt
   * and holds the delivery until `now + leaseMs`.
   */
  claimDeliveries(request: LeaseRequest): Promise<ClaimedDelivery[]>;
  /** Removes the delivery a held claim names. `lost` when the claim is no longer the delivery's. */
  completeDelivery(claim: string): Promise<"settled" | "lost">;
  /** Hands a held claim back, visible again at `visibleAt`. */
  releaseDelivery(claim: string, visibleAt: number): Promise<"settled" | "lost">;
  /** Removes a held claim's delivery for good; the log entry keeps its failure. */
  killDelivery(claim: string): Promise<"settled" | "lost">;
  /**
   * The earliest instant anything becomes due: a group's `dueAt` (or its lease's
   * expiry, while leased), a delivery's `visibleAt` (or its claim's expiry, while
   * claimed), a firing alert's `endsAt` and an unannounced silence's `endsAt`.
   */
  nextDueAt(): Promise<number | undefined>;

  /**
   * Deletes resolved alerts in no group resolved before `cutoffs.resolvedAlerts`,
   * silences that ended before `cutoffs.silences` and log entries created before
   * `cutoffs.notifications`, and answers how many of each it deleted.
   */
  purge(cutoffs: { resolvedAlerts: number; silences: number; notifications: number }): Promise<PurgeCounts>;
}

export interface PurgeCounts {
  alerts: number;
  silences: number;
  notifications: number;
}

export interface LeaseRequest {
  owner: string;
  now: number;
  leaseMs: number;
  limit: number;
}

export interface AlertQuery {
  ids?: readonly string[];
  /** Firing alerts only (`true`) or resolved only (`false`). */
  firing?: boolean;
  /** Alerts belonging to this group. */
  group?: string;
  /** Firing alerts whose `endsAt` is at or before this instant. */
  endedBy?: number;
  lock?: boolean;
}

export interface GroupQuery {
  ids?: readonly string[];
  lock?: boolean;
}

export interface SilenceQuery {
  ids?: readonly string[];
  /** Silences whose `endsAt` is at or before this instant and whose end was not yet announced. */
  endedUnannouncedBy?: number;
  lock?: boolean;
}

export interface NotificationQuery {
  ids?: readonly string[];
  group?: string;
  receiver?: string;
  /** Entries strictly older than this position in the listing order. */
  before?: { createdAt: number; id: string };
  limit: number;
}

/** An actor acknowledging an alert: a person or a system, by an identifier of the caller's. */
export interface Actor {
  kind: "user" | "system";
  id: string;
}

export interface StoredAlert {
  /** `alt_…`, derived from the label set: one id per identity, for every episode. */
  id: string;
  fingerprint: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  generatorURL: string;
  startsAt: number;
  /** When it resolves (or resolved); every firing alert has one. */
  endsAt: number;
  updatedAt: number;
  /** When it last stopped firing; null while firing. */
  resolvedAt: number | null;
  acknowledgement: { actor: Actor; comment: string | null; at: number } | null;
  /** The groups the alert belongs to until each has told its receivers it resolved. */
  groups: string[];
}

export interface StoredGroup {
  /** `agr_…`, derived from the route and the group labels. */
  id: string;
  /** The route the group was made for, as its index path in the routing tree (`0`, `0.1`). */
  route: string;
  labels: Record<string, string>;
  receiver: string;
  createdAt: number;
  /** When the group next flushes. */
  dueAt: number;
  lastFlushAt: number | null;
  /** Counts flushes; part of every notification id the group mints. */
  flushes: number;
  lease: { owner: string; token: number; expiresAt: number } | null;
  /** The manager's own pacing state; opaque to the store, kept as plain JSON. */
  state: Record<string, unknown>;
}

export interface StoredSilence {
  /** `sil_…`. */
  id: string;
  matchers: Matcher[];
  startsAt: number;
  endsAt: number;
  createdBy: string;
  comment: string;
  createdAt: number;
  updatedAt: number;
  /** Whether its end was announced. */
  endAnnounced: boolean;
}

export interface Matcher {
  label: string;
  op: "=" | "!=" | "=~" | "!~";
  value: string;
}

export interface StoredNotification {
  /** `ntf_…`, derived from the group, the receiver, the integration and the flush. */
  id: string;
  group: string;
  receiver: string;
  /** The integration's name on the receiver. */
  integration: string;
  status: "firing" | "resolved" | "acknowledged";
  /** The notification handed to the integration, as plain JSON with instants in milliseconds. */
  payload: Record<string, unknown>;
  state: "pending" | "sent" | "failed";
  attempts: number;
  lastError: { code: string; message: string } | null;
  createdAt: number;
  updatedAt: number;
  sentAt: number | null;
}

export interface DeliveryRequest {
  /** The notification id; a delivery is that notification's to deliver. */
  id: string;
  /** Deliveries of one key are claimed one at a time, in enqueue order. */
  orderingKey: string;
  enqueuedAt: number;
  visibleAt: number;
}

export interface ClaimedDelivery {
  id: string;
  orderingKey: string;
  /** Opaque token naming this claim; complete / release / kill take it. */
  claim: string;
  /** This claim's attempt number; the first is 1. */
  attempt: number;
}

export function isAlertingStore(value: unknown): value is AlertingStore {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as AlertingStore).settings === "function" &&
    typeof (value as AlertingStore).transaction === "function"
  );
}
