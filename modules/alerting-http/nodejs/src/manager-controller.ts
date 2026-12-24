import type {
  AcknowledgementOutcome,
  AcknowledgementRequest,
  AlertGroupView,
  AlertingManager,
  AlertListQuery,
  AlertView,
  GroupListQuery,
  ManagerSession,
  Matcher,
  PostedAlert,
  PostedAlertOutcome,
  SilenceListQuery,
  SilenceRequest,
  SilenceView,
} from "@telorun/alerting";
import type { ControllerContext, ResourceContext } from "@telorun/sdk";
import { alertmanagerFingerprint } from "./fingerprint.js";
import { formatMatcher, fromWireMatcher, toWireMatcher } from "./matcher-syntax.js";
import { RemoteCall, type RemoteAnswer, type RemoteRequest } from "./remote-call.js";

/**
 * `AlertingHttp.Manager` — an `Alerting.Manager` reached over Alertmanager's v2 API,
 * whether the server is an Alertmanager or another Telo application serving
 * `AlertingHttp.Api`. Alerts are identified by their fingerprint; acknowledgement
 * is `/api/v2/acknowledgements`, which only a Telo manager serves.
 */
export function register(_ctx: ControllerContext): void {}

interface ManagerManifest {
  kind?: string;
  metadata?: { name?: string };
  client: unknown;
  url: string;
}

interface WireAlert {
  id?: string;
  fingerprint: string;
  labels: Record<string, string>;
  annotations?: Record<string, string>;
  startsAt: string;
  endsAt: string;
  updatedAt: string;
  generatorURL?: string;
  receivers?: { name: string }[];
  status?: {
    state?: string;
    silencedBy?: string[];
    inhibitedBy?: string[];
    acknowledged?: { actor: { kind: "user" | "system"; id: string }; comment?: string | null; at: string };
  };
}

interface WireSilence {
  id: string;
  matchers: unknown[];
  startsAt: string;
  endsAt: string;
  createdBy: string;
  comment: string;
  updatedAt: string;
  status?: { state?: string };
}

const instant = (text: string) => Date.parse(text);
const iso = (ms: number) => new Date(ms).toISOString();

function alertView(wire: WireAlert): AlertView {
  const acknowledged = wire.status?.acknowledged;
  return {
    id: wire.id ?? wire.fingerprint,
    fingerprint: wire.fingerprint,
    labels: wire.labels,
    annotations: wire.annotations ?? {},
    startsAt: instant(wire.startsAt),
    endsAt: instant(wire.endsAt),
    updatedAt: instant(wire.updatedAt),
    generatorURL: wire.generatorURL ?? "",
    receivers: (wire.receivers ?? []).map((r) => r.name),
    status: {
      state: wire.status?.state === "suppressed" ? "suppressed" : "active",
      silencedBy: wire.status?.silencedBy ?? [],
      inhibitedBy: wire.status?.inhibitedBy ?? [],
      acknowledged: acknowledged ? { actor: acknowledged.actor, comment: acknowledged.comment ?? null, at: instant(acknowledged.at) } : null,
    },
  };
}

function silenceView(wire: WireSilence): SilenceView {
  const state = wire.status?.state;
  return {
    id: wire.id,
    matchers: wire.matchers.map(fromWireMatcher),
    startsAt: instant(wire.startsAt),
    endsAt: instant(wire.endsAt),
    createdBy: wire.createdBy,
    comment: wire.comment,
    updatedAt: instant(wire.updatedAt),
    status: { state: state === "pending" || state === "expired" ? state : "active" },
  };
}

function filterQuery(filter: readonly Matcher[]): [string, string][] {
  return filter.map((matcher) => ["filter", formatMatcher(matcher)]);
}

/** A name as a pattern matching exactly it. */
const exactPattern = (name: string) => `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;

function reasonOf(answer: RemoteAnswer): string {
  if (typeof answer.body === "string") return answer.body;
  return (answer.body as { message?: string } | undefined)?.message ?? answer.text;
}

class RemoteManager implements AlertingManager {
  constructor(
    private readonly remote: RemoteCall,
    private readonly ctx: ResourceContext,
  ) {}

  /** The request, answered 2xx; any other answer is the failure it is. */
  async #ok(request: RemoteRequest, session: ManagerSession): Promise<RemoteAnswer> {
    const answer = await this.remote.send(request, session.ctx);
    if (answer.status < 200 || answer.status >= 300) throw this.remote.refused(request, answer);
    return answer;
  }

  async postAlerts(alerts: readonly PostedAlert[], session: ManagerSession): Promise<PostedAlertOutcome[]> {
    await this.#ok(
      {
        method: "POST",
        path: "/api/v2/alerts",
        // An alert is its labels: posting it again updates the one posted.
        idempotent: true,
        body: alerts.map((alert) => ({
          labels: alert.labels,
          ...(alert.annotations ? { annotations: alert.annotations } : {}),
          ...(alert.startsAt === undefined ? {} : { startsAt: iso(alert.startsAt) }),
          ...(alert.endsAt === undefined ? {} : { endsAt: iso(alert.endsAt) }),
          ...(alert.generatorURL ? { generatorURL: alert.generatorURL } : {}),
        })),
      },
      session,
    );
    return alerts.map((alert) => {
      const fingerprint = alertmanagerFingerprint(alert.labels);
      return { id: fingerprint, fingerprint, status: alert.endsAt !== undefined && alert.endsAt <= session.now ? "resolved" : "firing" };
    });
  }

  async listAlerts(query: AlertListQuery, session: ManagerSession): Promise<AlertView[]> {
    const answer = await this.#ok(
      {
        method: "GET",
        path: "/api/v2/alerts",
        query: [
          ["active", String(query.active)],
          ["silenced", String(query.silenced)],
          ["inhibited", String(query.inhibited)],
          ...filterQuery(query.filter),
          ...(query.receiver === undefined ? [] : [["receiver", exactPattern(query.receiver)] as [string, string]]),
        ],
      },
      session,
    );
    return (answer.body as WireAlert[]).map(alertView);
  }

  async listAlertGroups(query: GroupListQuery, session: ManagerSession): Promise<AlertGroupView[]> {
    const answer = await this.#ok(
      {
        method: "GET",
        path: "/api/v2/alerts/groups",
        query: [...filterQuery(query.filter), ...(query.receiver === undefined ? [] : [["receiver", exactPattern(query.receiver)] as [string, string]])],
      },
      session,
    );
    return (answer.body as { id?: string; labels: Record<string, string>; receiver: { name: string }; alerts: WireAlert[] }[]).map((group) => ({
      id: group.id ?? `${group.receiver.name}:${JSON.stringify(Object.entries(group.labels).sort())}`,
      labels: group.labels,
      receiver: group.receiver.name,
      alerts: group.alerts.map(alertView),
    }));
  }

  async createSilence(silence: SilenceRequest, session: ManagerSession): Promise<{ status: "created"; id: string } | { status: "invalid"; reason: string }> {
    const request: RemoteRequest = {
      method: "POST",
      path: "/api/v2/silences",
      body: {
        matchers: silence.matchers.map(toWireMatcher),
        startsAt: iso(silence.startsAt ?? session.now),
        endsAt: iso(silence.endsAt),
        createdBy: silence.createdBy,
        comment: silence.comment,
      },
    };
    const answer = await this.remote.send(request, session.ctx);
    if (answer.status === 400) return { status: "invalid", reason: reasonOf(answer) };
    if (answer.status < 200 || answer.status >= 300) throw this.remote.refused(request, answer);
    return { status: "created", id: (answer.body as { silenceID: string }).silenceID };
  }

  async expireSilence(id: string, session: ManagerSession): Promise<{ status: "expired" } | { status: "notFound" }> {
    const request: RemoteRequest = { method: "DELETE", path: `/api/v2/silence/${encodeURIComponent(id)}` };
    const answer = await this.remote.send(request, session.ctx);
    if (answer.status === 404) return { status: "notFound" };
    if (answer.status < 200 || answer.status >= 300) throw this.remote.refused(request, answer);
    return { status: "expired" };
  }

  async listSilences(query: SilenceListQuery, session: ManagerSession): Promise<SilenceView[]> {
    const answer = await this.#ok({ method: "GET", path: "/api/v2/silences", query: filterQuery(query.filter) }, session);
    return (answer.body as WireSilence[]).map(silenceView);
  }

  acknowledge(request: AcknowledgementRequest, session: ManagerSession): Promise<AcknowledgementOutcome> {
    return this.#acknowledgement("POST", "acknowledged", request, session);
  }

  unacknowledge(request: AcknowledgementRequest, session: ManagerSession): Promise<AcknowledgementOutcome> {
    return this.#acknowledgement("DELETE", "unacknowledged", request, session);
  }

  /** The endpoint is Telo's; a server without it answers 404 or 405, which is `unsupported`. */
  async #acknowledgement(method: "POST" | "DELETE", answered: string, request: AcknowledgementRequest, session: ManagerSession): Promise<AcknowledgementOutcome> {
    const call: RemoteRequest = {
      method,
      path: "/api/v2/acknowledgements",
      body: {
        ...(request.alert === undefined ? {} : { alert: request.alert }),
        ...(request.matchers === undefined ? {} : { matchers: request.matchers.map(toWireMatcher) }),
        ...(request.comment === undefined ? {} : { comment: request.comment }),
      },
    };
    const answer = await this.remote.send(call, session.ctx);
    if ((answer.body as { code?: string } | undefined)?.code === "ALERT_NOT_FOUND" && answer.status === 404) return { status: "notFound" };
    if (answer.status === 404 || answer.status === 405 || answer.status === 501) return { status: "unsupported" };
    if (answer.status < 200 || answer.status >= 300) throw this.remote.refused(call, answer);
    return { status: "done", alerts: (answer.body as Record<string, string[]>)[answered] ?? [] };
  }

  async listReceivers(session: ManagerSession): Promise<string[]> {
    const answer = await this.#ok({ method: "GET", path: "/api/v2/receivers" }, session);
    return (answer.body as { name: string }[]).map((receiver) => receiver.name);
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: ManagerManifest, ctx: ResourceContext): Promise<RemoteManager> {
  const label = `${resource.kind ?? "AlertingHttp.Manager"} "${resource.metadata?.name ?? ""}"`;
  return new RemoteManager(new RemoteCall(label, resource.client, resource.url, ctx), ctx);
}
