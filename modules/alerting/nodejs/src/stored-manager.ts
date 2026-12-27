import { failsAgain, type InvokeContext } from "@telorun/sdk";
import { alertIdOf, fingerprintOf, groupIdOf, newSilenceId, notificationIdOf } from "./alert-identity.js";
import { timestampOf } from "./instants.js";
import { labelsMatch, matcherMatches, silenceMatchersProblem } from "./label-matcher.js";
import type {
  AcknowledgementOutcome,
  AcknowledgementRequest,
  AlertGroupView,
  AlertingEvent,
  AlertingManager,
  AlertListQuery,
  AlertView,
  GroupListQuery,
  ManagerSession,
  NotificationListQuery,
  NotificationLog,
  NotificationView,
  PostedAlert,
  PostedAlertOutcome,
  SilenceListQuery,
  SilenceRequest,
  SilenceView,
} from "./manager-contract.js";
import { commonEntries, pacingOf, planFlush } from "./notification-plan.js";
import { INTEGRATION_NOT_FOUND, type ReceiverBinding } from "./receiver.js";
import { findRoute, groupLabelsOf, matchRoutes, receiversOf, type RouteNode } from "./routing.js";
import type { AlertingStore, AlertingTransaction, ClaimedDelivery, StoredAlert, StoredGroup, StoredNotification, StoredSilence } from "./store-contract.js";
import { silenceActive, suppressionOf, type InhibitRule, type Suppression } from "./suppression.js";

export interface ManagerConfig {
  route: RouteNode;
  inhibitRules: InhibitRule[];
  resolveTimeoutMs: number;
  /** The URL's text, or null when the manager declares none. */
  externalUrl: string | null;
}

/** How long a dispatcher holds a group it flushes, and a delivery it sends. */
export const GROUP_LEASE_MS = 30_000;
export const DELIVERY_LEASE_MS = 120_000;
/** A notification is handed over at most this many times, a claim that lapsed unsettled included. */
export const MAX_DELIVERY_ATTEMPTS = 8;
/** The last claim allowed lapsed before its outcome was recorded; the notification is not handed over again. */
export const DELIVERY_LEASE_EXPIRED = "ERR_DELIVERY_LEASE_EXPIRED";

/** The wait before the next attempt after `attempt` failed: 0.5 s doubling, at most 5 min. */
export function retryDelayMs(attempt: number): number {
  return Math.min(500 * 2 ** (attempt - 1), 300_000);
}

/** An attempt's outcome; a `terminal` failure is not retried, since no later attempt can succeed in this configuration. */
export type DeliveryOutcome = { ok: true } | { ok: false; terminal: boolean; error: { code: string; message: string } };

function announcer(session: ManagerSession): (event: AlertingEvent) => Promise<void> {
  return session.announce ?? (async () => {});
}

function ack(alert: StoredAlert) {
  return alert.acknowledgement;
}

function encodeCursor(entry: StoredNotification): string {
  return Buffer.from(JSON.stringify({ c: entry.createdAt, i: entry.id })).toString("base64url");
}

function decodeCursor(cursor: string): { createdAt: number; id: string } | undefined {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { c?: unknown; i?: unknown };
    if (typeof value.c !== "number" || typeof value.i !== "string") return undefined;
    return { createdAt: value.c, id: value.i };
  } catch {
    return undefined;
  }
}

/**
 * The manager behind `Alerting.StoredManager`: every operation's semantics over an
 * `AlertingStore`, and what `Alerting.Dispatcher` drives — flushing due groups,
 * delivering notifications, resolving alerts nobody re-posted, ending silences and
 * purging past retention.
 */
export class StoredManager implements AlertingManager, NotificationLog {
  readonly receivers: Map<string, ReceiverBinding>;
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly store: AlertingStore,
    readonly config: ManagerConfig,
  ) {
    this.receivers = receiversOf(config.route);
  }

  /** Calls `listener` after every change that may make a group or a delivery due sooner; answers its removal. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  async postAlerts(alerts: readonly PostedAlert[], session: ManagerSession): Promise<PostedAlertOutcome[]> {
    const { now } = session;
    const outcome = await this.store.transaction(session.zone, async (tx) => {
      const ids = [...new Set(alerts.map((a) => alertIdOf(a.labels)))];
      const held = new Map((await tx.alerts({ ids, lock: true })).map((a) => [a.id, a]));
      const events: AlertingEvent[] = [];
      const outcomes: PostedAlertOutcome[] = [];
      const groupIds = new Map<string, { route: RouteNode; labels: Record<string, string> }>();
      for (const posted of alerts) {
        const id = alertIdOf(posted.labels);
        const fingerprint = fingerprintOf(posted.labels);
        const startsAt = posted.startsAt ?? now;
        const endsAt = posted.endsAt ?? now + this.config.resolveTimeoutMs;
        const ended = endsAt <= now;
        const prev = held.get(id);
        let next: StoredAlert;
        if (prev && prev.resolvedAt === null) {
          next = {
            ...prev,
            annotations: posted.annotations ?? prev.annotations,
            generatorURL: posted.generatorURL ?? prev.generatorURL,
            startsAt: Math.min(prev.startsAt, startsAt),
            endsAt,
            updatedAt: now,
          };
          if (ended) {
            next.resolvedAt = now;
            next.acknowledgement = null;
            events.push({ type: "alertResolved", payload: { alert: id, fingerprint, labels: next.labels, startsAt: next.startsAt, endsAt, reason: "posted" } });
          }
        } else {
          next = {
            id,
            fingerprint,
            labels: { ...posted.labels },
            annotations: { ...(posted.annotations ?? {}) },
            generatorURL: posted.generatorURL ?? "",
            startsAt,
            endsAt,
            updatedAt: now,
            resolvedAt: ended ? now : null,
            acknowledgement: null,
            groups: prev?.groups ?? [],
          };
          if (!ended) {
            events.push({ type: "alertFired", payload: { alert: id, fingerprint, labels: next.labels, annotations: next.annotations, startsAt } });
          }
        }
        if (next.resolvedAt === null) {
          for (const route of matchRoutes(this.config.route, next.labels)) {
            const labels = groupLabelsOf(route, next.labels);
            const group = groupIdOf(route.id, labels);
            groupIds.set(group, { route, labels });
            if (!next.groups.includes(group)) next.groups = [...next.groups, group];
          }
        }
        held.set(id, next);
        outcomes.push({ id, fingerprint, status: next.resolvedAt === null ? "firing" : "resolved" });
      }
      const existing = new Set((await tx.groups({ ids: [...groupIds.keys()], lock: true })).map((g) => g.id));
      const created: StoredGroup[] = [];
      for (const [id, { route, labels }] of groupIds) {
        if (existing.has(id)) continue;
        created.push({
          id,
          route: route.id,
          labels,
          receiver: route.receiver.name,
          createdAt: now,
          dueAt: now + route.groupWaitMs,
          lastFlushAt: null,
          flushes: 0,
          lease: null,
          state: {},
        });
      }
      await tx.putAlerts([...held.values()]);
      if (created.length > 0) await tx.putGroups(created);
      const announce = announcer(session);
      for (const event of events) await announce(event);
      return outcomes;
    }, session.ctx);
    this.changed();
    return outcome;
  }

  private receiverNames(labels: Record<string, string>): string[] {
    return [...new Set(matchRoutes(this.config.route, labels).map((r) => r.receiver.name))];
  }

  private view(alert: StoredAlert, suppression: Suppression | undefined): AlertView {
    const silencedBy = suppression?.silencedBy ?? [];
    const inhibitedBy = suppression?.inhibitedBy ?? [];
    return {
      id: alert.id,
      fingerprint: alert.fingerprint,
      labels: alert.labels,
      annotations: alert.annotations,
      startsAt: alert.startsAt,
      endsAt: alert.endsAt,
      updatedAt: alert.updatedAt,
      generatorURL: alert.generatorURL,
      receivers: this.receiverNames(alert.labels),
      status: {
        state: alert.resolvedAt !== null ? "resolved" : silencedBy.length > 0 || inhibitedBy.length > 0 ? "suppressed" : "active",
        silencedBy: alert.resolvedAt !== null ? [] : silencedBy,
        inhibitedBy: alert.resolvedAt !== null ? [] : inhibitedBy,
        acknowledged: alert.acknowledgement,
      },
    };
  }

  private async suppressionFor(tx: AlertingTransaction, alerts: readonly StoredAlert[], now: number) {
    const firing = await tx.alerts({ firing: true });
    const silences = await tx.silences({});
    return suppressionOf(alerts, firing, silences, this.config.inhibitRules, now);
  }

  private admitted(view: AlertView, query: AlertListQuery): boolean {
    if (!labelsMatch(query.filter, view.labels)) return false;
    if (query.receiver !== undefined && !view.receivers.includes(query.receiver)) return false;
    if (view.status.state === "resolved") return query.resolved;
    if (view.status.silencedBy.length > 0 && !query.silenced) return false;
    if (view.status.inhibitedBy.length > 0 && !query.inhibited) return false;
    if (view.status.state === "active" && !query.active) return false;
    return true;
  }

  async listAlerts(query: AlertListQuery, session: ManagerSession): Promise<AlertView[]> {
    return this.store.transaction(undefined, async (tx) => {
      const alerts = await tx.alerts(query.resolved ? {} : { firing: true });
      const suppression = await this.suppressionFor(tx, alerts, session.now);
      return alerts
        .map((a) => this.view(a, suppression.get(a.fingerprint)))
        .filter((v) => this.admitted(v, query))
        .sort((a, b) => a.startsAt - b.startsAt || a.id.localeCompare(b.id));
    }, session.ctx);
  }

  async listAlertGroups(query: GroupListQuery, session: ManagerSession): Promise<AlertGroupView[]> {
    return this.store.transaction(undefined, async (tx) => {
      const groups = (await tx.groups({})).filter((g) => query.receiver === undefined || g.receiver === query.receiver);
      // Firing alerts and silences are read once; each group's suppression is judged over them.
      const firing = await tx.alerts({ firing: true });
      const silences = await tx.silences({});
      const byGroup = new Map<string, StoredAlert[]>();
      for (const alert of firing) {
        if (!labelsMatch(query.filter, alert.labels)) continue;
        for (const id of alert.groups) {
          const held = byGroup.get(id);
          if (held) held.push(alert);
          else byGroup.set(id, [alert]);
        }
      }
      const out: AlertGroupView[] = [];
      for (const group of groups) {
        const alerts = byGroup.get(group.id) ?? [];
        if (alerts.length === 0) continue;
        const suppression = suppressionOf(alerts, firing, silences, this.config.inhibitRules, session.now);
        out.push({
          id: group.id,
          labels: group.labels,
          receiver: group.receiver,
          alerts: alerts.map((a) => this.view(a, suppression.get(a.fingerprint))).sort((a, b) => a.startsAt - b.startsAt || a.id.localeCompare(b.id)),
        });
      }
      return out.sort((a, b) => a.receiver.localeCompare(b.receiver) || a.id.localeCompare(b.id));
    }, session.ctx);
  }

  async createSilence(silence: SilenceRequest, session: ManagerSession) {
    const { now } = session;
    const problem = silenceMatchersProblem(silence.matchers);
    if (problem) return { status: "invalid" as const, reason: problem };
    const startsAt = silence.startsAt ?? now;
    if (silence.endsAt <= startsAt) return { status: "invalid" as const, reason: "the silence ends before it starts" };
    if (silence.endsAt <= now) return { status: "invalid" as const, reason: "the silence ends in the past" };
    const stored: StoredSilence = {
      id: newSilenceId(now),
      matchers: silence.matchers.map((m) => ({ ...m })),
      startsAt,
      endsAt: silence.endsAt,
      createdBy: silence.createdBy,
      comment: silence.comment,
      createdAt: now,
      updatedAt: now,
      endAnnounced: false,
    };
    await this.store.transaction(session.zone, async (tx) => {
      await tx.putSilences([stored]);
      await announcer(session)({
        type: "silenceCreated",
        payload: { silence: stored.id, matchers: stored.matchers, startsAt, endsAt: stored.endsAt, createdBy: stored.createdBy, comment: stored.comment },
      });
    }, session.ctx);
    return { status: "created" as const, id: stored.id };
  }

  async expireSilence(id: string, session: ManagerSession) {
    const { now } = session;
    const outcome = await this.store.transaction(session.zone, async (tx) => {
      const [silence] = await tx.silences({ ids: [id], lock: true });
      if (!silence || silence.endsAt <= now) return { status: "notFound" as const };
      const expired: StoredSilence = { ...silence, startsAt: Math.min(silence.startsAt, now), endsAt: now, updatedAt: now, endAnnounced: true };
      await tx.putSilences([expired]);
      await announcer(session)({ type: "silenceExpired", payload: { silence: id, matchers: expired.matchers, endsAt: now, reason: "requested" } });
      return { status: "expired" as const };
    }, session.ctx);
    if (outcome.status === "expired") this.changed();
    return outcome;
  }

  async listReceivers(): Promise<string[]> {
    return [...this.receivers.keys()].sort();
  }

  async listSilences(query: SilenceListQuery, session: ManagerSession): Promise<SilenceView[]> {
    const { now } = session;
    const silences = await this.store.transaction(undefined, (tx) => tx.silences({}), session.ctx);
    return silences
      .filter((s) => query.filter.every((f) => s.matchers.some((m) => m.label === f.label && matcherMatches(f, m.value))))
      .map((s) => ({
        id: s.id,
        matchers: s.matchers,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        createdBy: s.createdBy,
        comment: s.comment,
        updatedAt: s.updatedAt,
        status: { state: silenceActive(s, now) ? ("active" as const) : s.startsAt > now ? ("pending" as const) : ("expired" as const) },
      }))
      .sort((a, b) => a.startsAt - b.startsAt || a.id.localeCompare(b.id));
  }

  private async targets(tx: AlertingTransaction, request: AcknowledgementRequest): Promise<StoredAlert[] | undefined> {
    if (request.alert !== undefined) {
      const [alert] = await tx.alerts({ ids: [request.alert], lock: true });
      return alert && alert.resolvedAt === null ? [alert] : undefined;
    }
    return (await tx.alerts({ firing: true, lock: true })).filter((a) => labelsMatch(request.matchers ?? [], a.labels));
  }

  async acknowledge(request: AcknowledgementRequest, session: ManagerSession): Promise<AcknowledgementOutcome> {
    const { now } = session;
    return this.store.transaction(session.zone, async (tx) => {
      const targets = await this.targets(tx, request);
      if (!targets) return { status: "notFound" as const };
      const changed = targets.filter((a) => ack(a) === null).map((a) => ({
        ...a,
        acknowledgement: { actor: { ...request.actor }, comment: request.comment ?? null, at: now },
        updatedAt: now,
      }));
      await tx.putAlerts(changed);
      const announce = announcer(session);
      for (const alert of changed) {
        await announce({
          type: "alertAcknowledged",
          payload: { alert: alert.id, fingerprint: alert.fingerprint, labels: alert.labels, actor: alert.acknowledgement.actor, comment: alert.acknowledgement.comment, at: now },
        });
      }
      return { status: "done" as const, alerts: changed.map((a) => a.id) };
    }, session.ctx);
  }

  async unacknowledge(request: AcknowledgementRequest, session: ManagerSession): Promise<AcknowledgementOutcome> {
    const { now } = session;
    return this.store.transaction(session.zone, async (tx) => {
      const targets = await this.targets(tx, request);
      if (!targets) return { status: "notFound" as const };
      const changed = targets.filter((a) => ack(a) !== null).map((a) => ({ ...a, acknowledgement: null, updatedAt: now }));
      await tx.putAlerts(changed);
      return { status: "done" as const, alerts: changed.map((a) => a.id) };
    }, session.ctx);
  }

  async listNotifications(query: NotificationListQuery, session: ManagerSession) {
    const before = query.cursor !== undefined ? decodeCursor(query.cursor) : undefined;
    if (query.cursor !== undefined && !before) return { status: "cursorInvalid" as const };
    const page = await this.store.transaction(
      undefined,
      (tx) => tx.notifications({ group: query.group, receiver: query.receiver, before, limit: query.limit + 1 }),
      session.ctx,
    );
    const shown = page.slice(0, query.limit);
    const notifications: NotificationView[] = shown.map((n) => ({
      id: n.id,
      group: n.group,
      receiver: n.receiver,
      integration: n.integration,
      status: n.status,
      alerts: ((n.payload.alerts as { id: string }[] | undefined) ?? []).map((a) => a.id),
      state: n.state,
      attempts: n.attempts,
      lastError: n.lastError,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      sentAt: n.sentAt,
    }));
    return page.length > query.limit ? { notifications, next: encodeCursor(shown[shown.length - 1]!) } : { notifications };
  }

  // ---- What the dispatcher drives -------------------------------------------------

  /** Resolves every firing alert whose `endsAt` has passed, announcing each once. */
  async resolveEnded(session: ManagerSession): Promise<number> {
    const { now } = session;
    const count = await this.store.transaction(session.zone, async (tx) => {
      const ended = await tx.alerts({ firing: true, endedBy: now, lock: true });
      const resolved = ended.map((a) => ({ ...a, resolvedAt: now, acknowledgement: null, updatedAt: now }));
      await tx.putAlerts(resolved);
      const announce = announcer(session);
      for (const a of resolved) {
        await announce({ type: "alertResolved", payload: { alert: a.id, fingerprint: a.fingerprint, labels: a.labels, startsAt: a.startsAt, endsAt: a.endsAt, reason: "ended" } });
      }
      return resolved.length;
    }, session.ctx);
    return count;
  }

  /** Announces the end of every silence whose `endsAt` has passed, once each. */
  async endSilences(session: ManagerSession): Promise<void> {
    const { now } = session;
    await this.store.transaction(session.zone, async (tx) => {
      const ended = await tx.silences({ endedUnannouncedBy: now, lock: true });
      await tx.putSilences(ended.map((s) => ({ ...s, endAnnounced: true, updatedAt: now })));
      const announce = announcer(session);
      for (const s of ended) {
        await announce({ type: "silenceExpired", payload: { silence: s.id, matchers: s.matchers, endsAt: s.endsAt, reason: "ended" } });
      }
    }, session.ctx);
  }

  /** Leases up to `limit` due groups for `owner` and flushes each; answers how many it flushed. */
  async flushDueGroups(owner: string, limit: number, now: number, ctx?: InvokeContext): Promise<number> {
    const leased = await this.store.transaction(undefined, (tx) => tx.leaseGroups({ owner, now, leaseMs: GROUP_LEASE_MS, limit }), ctx);
    let flushed = 0;
    for (const group of leased) if (await this.flushGroup(group, owner, now, ctx)) flushed++;
    return flushed;
  }

  /** One flush, fenced by the lease token: a group whose lease another dispatcher has since taken is left to it. */
  private async flushGroup(leased: StoredGroup, owner: string, now: number, ctx?: InvokeContext): Promise<boolean> {
    return this.store.transaction(undefined, async (tx) => {
      const [group] = await tx.groups({ ids: [leased.id], lock: true });
      if (!group || group.lease?.owner !== owner || group.lease.token !== leased.lease?.token) return false;
      const alerts = await tx.alerts({ group: group.id });
      const route = findRoute(this.config.route, group.route);
      if (!route || alerts.length === 0) {
        await tx.putAlerts(alerts.map((a) => ({ ...a, groups: a.groups.filter((g) => g !== group.id) })));
        await tx.deleteGroups([group.id]);
        return true;
      }
      const suppression = await this.suppressionFor(tx, alerts, now);
      const suppressed = new Set(
        [...suppression].filter(([, s]) => s.silencedBy.length > 0 || s.inhibitedBy.length > 0).map(([fingerprint]) => fingerprint),
      );
      const plan = planFlush(route, alerts, suppressed, pacingOf(group.state), now);
      const flush = group.flushes + 1;
      const entries: StoredNotification[] = plan.notifications.map((planned) => ({
        id: notificationIdOf(group.id, flush, planned.receiver.name, planned.integration),
        group: group.id,
        receiver: planned.receiver.name,
        integration: planned.integration,
        status: planned.status,
        payload: {
          status: planned.status,
          receiver: planned.receiver.name,
          groupLabels: group.labels,
          commonLabels: commonEntries(planned.alerts.map((a) => a.labels)),
          commonAnnotations: commonEntries(planned.alerts.map((a) => a.annotations)),
          externalUrl: this.config.externalUrl,
          alerts: planned.alerts.map((a) => ({
            id: a.id,
            fingerprint: a.fingerprint,
            status: a.resolvedAt === null ? "firing" : "resolved",
            acknowledged: a.acknowledgement !== null,
            labels: a.labels,
            annotations: a.annotations,
            startsAt: a.startsAt,
            endsAt: a.resolvedAt === null ? null : a.endsAt,
            generatorURL: a.generatorURL,
          })),
        },
        state: "pending",
        attempts: 0,
        lastError: null,
        createdAt: now,
        updatedAt: now,
        sentAt: null,
      }));
      if (entries.length > 0) {
        await tx.putNotifications(entries);
        await tx.enqueueDeliveries(entries.map((e) => ({ id: e.id, orderingKey: `${e.group}/${e.receiver}/${e.integration}`, enqueuedAt: now, visibleAt: now })));
      }
      const departing = new Set(plan.departing.map((a) => a.id));
      if (departing.size > 0) {
        await tx.putAlerts(plan.departing.map((a) => ({ ...a, groups: a.groups.filter((g) => g !== group.id) })));
      }
      if (departing.size === alerts.length) {
        await tx.deleteGroups([group.id]);
      } else {
        await tx.putGroups([
          {
            ...group,
            flushes: plan.muted ? group.flushes : flush,
            lastFlushAt: now,
            dueAt: plan.dueAt,
            lease: null,
            state: plan.pacing as unknown as Record<string, unknown>,
          },
        ]);
      }
      return true;
    }, ctx);
  }

  async claimDeliveries(owner: string, limit: number, now: number, ctx?: InvokeContext): Promise<ClaimedDelivery[]> {
    return this.store.transaction(undefined, (tx) => tx.claimDeliveries({ owner, now, leaseMs: DELIVERY_LEASE_MS, limit }), ctx);
  }

  /** Hands a claimed delivery's notification to its integration; answers whether it was taken. */
  async attemptDelivery(delivery: ClaimedDelivery, ctx: InvokeContext): Promise<{ entry: StoredNotification | undefined; outcome: DeliveryOutcome }> {
    const [entry] = await this.store.transaction(undefined, (tx) => tx.notifications({ ids: [delivery.id], limit: 1 }), ctx);
    if (!entry) return { entry, outcome: { ok: false, terminal: true, error: { code: "ERR_NOTIFICATION_MISSING", message: `notification ${delivery.id} is no longer kept` } } };
    if (delivery.attempt > MAX_DELIVERY_ATTEMPTS) {
      const message = `the claim of attempt ${MAX_DELIVERY_ATTEMPTS} lapsed before its outcome was recorded, so notification ${delivery.id} is not handed over again`;
      return { entry, outcome: { ok: false, terminal: true, error: { code: DELIVERY_LEASE_EXPIRED, message } } };
    }
    const receiver = this.receivers.get(entry.receiver);
    if (!receiver) {
      return { entry, outcome: { ok: false, terminal: true, error: { code: "ERR_RECEIVER_UNDECLARED", message: `no receiver '${entry.receiver}' is named by this manager's routes` } } };
    }
    try {
      await receiver.deliver(celNotification(entry), entry.integration, ctx);
      return { entry, outcome: { ok: true } };
    } catch (error) {
      const e = error as { code?: unknown; message?: unknown };
      const code = typeof e.code === "string" ? e.code : "ERR_EXECUTION_FAILED";
      return {
        entry,
        outcome: { ok: false, terminal: code === INTEGRATION_NOT_FOUND || failsAgain(error), error: { code, message: typeof e.message === "string" ? e.message : String(error) } },
      };
    }
  }

  /**
   * Records an attempt's outcome under the delivery's claim and announces it: sent;
   * failed and retried after a backoff; or failed for good once `MAX_DELIVERY_ATTEMPTS`
   * attempts failed or lapsed, or at once for a terminal failure. A claim another dispatcher has since taken records nothing.
   */
  async settleDelivery(delivery: ClaimedDelivery, entry: StoredNotification | undefined, outcome: DeliveryOutcome, session: ManagerSession): Promise<void> {
    const { now } = session;
    const attempt = Math.min(delivery.attempt, MAX_DELIVERY_ATTEMPTS);
    await this.store.transaction(session.zone, async (tx) => {
      const final = !outcome.ok && (outcome.terminal || attempt >= MAX_DELIVERY_ATTEMPTS);
      const settled = outcome.ok
        ? await tx.completeDelivery(delivery.claim)
        : final
          ? await tx.killDelivery(delivery.claim)
          : await tx.releaseDelivery(delivery.claim, now + retryDelayMs(attempt));
      if (settled === "lost" || !entry) return;
      const base = { notification: entry.id, group: entry.group, receiver: entry.receiver, integration: entry.integration, status: entry.status, attempt };
      if (outcome.ok) {
        await tx.putNotifications([{ ...entry, state: "sent", attempts: attempt, lastError: null, updatedAt: now, sentAt: now }]);
        await announcer(session)({ type: "notificationSent", payload: base });
      } else {
        await tx.putNotifications([{ ...entry, state: final ? "failed" : "pending", attempts: attempt, lastError: outcome.error, updatedAt: now }]);
        await announcer(session)({ type: "notificationFailed", payload: { ...base, error: outcome.error, retrying: !final } });
      }
    }, session.ctx);
  }

  /** Purges what the store's retention has passed, announcing what went when anything did. */
  async purge(session: ManagerSession): Promise<void> {
    const { now } = session;
    const settings = this.store.settings();
    await this.store.transaction(session.zone, async (tx) => {
      const counts = await tx.purge({
        resolvedAlerts: now - settings.resolvedAlertsMs,
        silences: now - settings.silencesMs,
        notifications: now - settings.notificationsMs,
      });
      if (counts.alerts + counts.silences + counts.notifications > 0) await announcer(session)({ type: "alertsPurged", payload: counts });
    }, session.ctx);
  }

  async nextDueAt(ctx?: InvokeContext): Promise<number | undefined> {
    return this.store.transaction(undefined, (tx) => tx.nextDueAt(), ctx);
  }
}

/** The notification as an integration's `inputs` read it: its log entry's id, instants as timestamps. */
export function celNotification(entry: StoredNotification): Record<string, unknown> {
  const payload = entry.payload;
  const alerts = (payload.alerts as Record<string, unknown>[] | undefined) ?? [];
  return {
    ...payload,
    id: entry.id,
    alerts: alerts.map((a) => ({
      ...a,
      startsAt: timestampOf(a.startsAt as number),
      endsAt: a.endsAt === null ? null : timestampOf(a.endsAt as number),
    })),
  };
}

export function isStoredManager(value: unknown): value is StoredManager {
  return value instanceof Object && typeof (value as StoredManager).flushDueGroups === "function" && typeof (value as StoredManager).settleDelivery === "function";
}
