import { isAlertingManager, matcherMatches, type AlertingManager, type Matcher } from "@telorun/alerting";
import { resolveInvocableDispatcher, timestampMillis, type ControllerContext, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { failureOf, isClassified, problemOf, Refusal, type Answer } from "./api-answers.js";
import { fromWireMatcher, MatcherSyntaxError, parseMatchers, toWireMatcher } from "./matcher-syntax.js";
import { instantText, parseInstant, timestampOf } from "./wire-instants.js";

/**
 * `AlertingHttp.Api`'s routes — a `Telo.Mount` serving Alertmanager's v2 API
 * (https://github.com/prometheus/alertmanager/blob/main/api/v2/openapi.yaml) over
 * the alerting operations, so a change announces its events as it does from a
 * workflow. `/api/v2/acknowledgements` is Telo's own addition.
 */
export function register(_ctx: ControllerContext): void {}

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

const OPERATIONS = ["postAlerts", "listAlerts", "listAlertGroups", "silence", "expireSilence", "listSilences", "acknowledge", "unacknowledge"] as const;

interface RoutesManifest {
  kind?: string;
  metadata?: { name?: string };
  manager: unknown;
  [slot: string]: unknown;
}

interface Reply {
  code(status: number): Reply;
  header(name: string, value: string): Reply;
  send(body?: unknown): Reply;
}

interface Request {
  query: unknown;
  body: unknown;
  params: Record<string, string>;
}

interface App {
  route(options: { method: string; url: string; handler: (request: Request, reply: Reply) => Promise<Reply> }): void;
}

interface RequestScope {
  forRequest(request: unknown): {
    context: InvokeContext;
    principal: Readonly<Record<string, unknown>> | null;
    reject(error: unknown, options?: { unclaimed?: boolean }): void;
  };
}

interface Call {
  ctx: InvokeContext | undefined;
  actor: { kind: "user" | "system"; id: string };
  query: Query;
  request: Request;
}

/** The query string of a request: a repeated key is a list. */
class Query {
  constructor(private readonly values: Record<string, unknown>) {}

  all(name: string): string[] {
    const raw = this.values[name];
    return raw === undefined ? [] : (Array.isArray(raw) ? raw : [raw]).map(String);
  }

  one(name: string): string | undefined {
    return this.all(name)[0];
  }

  flag(name: string, fallback: boolean): boolean {
    const text = this.one(name);
    if (text === undefined || text === "") return fallback;
    if (text === "true") return true;
    if (text === "false") return false;
    throw new Refusal(400, `invalid parameter "${name}": cannot parse "${text}" to a boolean`);
  }
}

interface AlertRecord {
  id: string;
  fingerprint: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: unknown;
  endsAt: unknown;
  updatedAt: unknown;
  generatorURL: string;
  receivers: string[];
  status: {
    state: string;
    silencedBy: string[];
    inhibitedBy: string[];
    acknowledged: { actor: unknown; comment: string | null; at: unknown } | null;
  };
}

interface SilenceRecord {
  id: string;
  matchers: Matcher[];
  startsAt: unknown;
  endsAt: unknown;
  createdBy: string;
  comment: string;
  updatedAt: unknown;
  status: { state: string };
}

function gettableAlert(alert: AlertRecord) {
  const { acknowledged } = alert.status;
  return {
    id: alert.id,
    fingerprint: alert.fingerprint,
    labels: alert.labels,
    annotations: alert.annotations,
    startsAt: instantText(alert.startsAt),
    endsAt: instantText(alert.endsAt),
    updatedAt: instantText(alert.updatedAt),
    ...(alert.generatorURL === "" ? {} : { generatorURL: alert.generatorURL }),
    receivers: alert.receivers.map((name) => ({ name })),
    status: {
      state: alert.status.state === "suppressed" ? "suppressed" : "active",
      silencedBy: alert.status.silencedBy,
      inhibitedBy: alert.status.inhibitedBy,
      mutedBy: [] as string[],
      ...(acknowledged ? { acknowledged: { actor: acknowledged.actor, comment: acknowledged.comment, at: instantText(acknowledged.at) } } : {}),
    },
  };
}

function gettableSilence(silence: SilenceRecord) {
  return {
    id: silence.id,
    status: { state: silence.status.state },
    updatedAt: instantText(silence.updatedAt),
    matchers: silence.matchers.map(toWireMatcher),
    startsAt: instantText(silence.startsAt),
    endsAt: instantText(silence.endsAt),
    createdBy: silence.createdBy,
    comment: silence.comment,
  };
}

function filterOf(query: Query): Matcher[] {
  try {
    return query.all("filter").flatMap(parseMatchers);
  } catch (error) {
    if (error instanceof MatcherSyntaxError) throw new Refusal(400, `invalid parameter "filter": ${error.message}`);
    throw error;
  }
}

/** `receiver` is a pattern matched against the whole name, as Alertmanager reads it. */
function receiverFilter(query: Query): (names: string[]) => boolean {
  const pattern = query.one("receiver");
  if (pattern === undefined || pattern === "") return () => true;
  const matcher: Matcher = { label: "receiver", op: "=~", value: pattern };
  try {
    matcherMatches(matcher, "");
  } catch (error) {
    throw new Refusal(400, `invalid parameter "receiver": ${(error as Error).message}`);
  }
  return (names) => names.some((name) => matcherMatches(matcher, name));
}

function bodyObject(request: Request, what: string): Record<string, unknown> {
  const body = request.body;
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw new Refusal(400, `${what} must be a JSON object`);
  return body as Record<string, unknown>;
}

function wireMatchers(value: unknown, what: string): Matcher[] {
  if (!Array.isArray(value)) throw new Refusal(400, `${what} must be a list of matchers`);
  try {
    return value.map(fromWireMatcher);
  } catch (error) {
    if (error instanceof MatcherSyntaxError) throw new Refusal(400, `${what}: ${error.message}`);
    throw error;
  }
}

function instantField(value: unknown, name: string, required: boolean): ReturnType<typeof timestampOf> | undefined {
  if (value === undefined || value === null) {
    if (required) throw new Refusal(400, `${name} is required`);
    return undefined;
  }
  const ms = parseInstant(value);
  if (ms === undefined) throw new Refusal(400, `${name} is not an RFC 3339 date-time`);
  return timestampOf(ms);
}

function postableAlert(wire: unknown, index: number) {
  if (wire === null || typeof wire !== "object" || Array.isArray(wire)) throw new Refusal(400, `alert ${index} is not an object`);
  const { labels, annotations, startsAt, endsAt, generatorURL } = wire as Record<string, unknown>;
  const at = `alert ${index}`;
  const strings = (value: unknown, name: string) => {
    if (value === null || typeof value !== "object" || Array.isArray(value) || Object.values(value).some((v) => typeof v !== "string")) {
      throw new Refusal(400, `${at}: ${name} must map label names to text`);
    }
    return value as Record<string, string>;
  };
  const starts = instantField(startsAt, `${at}: startsAt`, false);
  const ends = instantField(endsAt, `${at}: endsAt`, false);
  return {
    labels: strings(labels, "labels"),
    ...(annotations === undefined || annotations === null ? {} : { annotations: strings(annotations, "annotations") }),
    ...(starts ? { startsAt: starts } : {}),
    ...(ends ? { endsAt: ends } : {}),
    ...(typeof generatorURL === "string" && generatorURL !== "" ? { generatorURL } : {}),
  };
}

const NO_BODY: Answer = { status: 200 };

/** Alertmanager answers a refused request with a JSON string. */
function managerAnswerOf(error: unknown): Answer {
  const failure = failureOf(error);
  if (failure.status === 404) return { status: 404 };
  return { status: failure.status, body: failure.message };
}

export class Routes {
  readonly #dispatch = new Map<string, Dispatch>();
  readonly #started: string;

  constructor(
    private readonly resource: RoutesManifest,
    private readonly ctx: ResourceContext,
    private readonly manager: AlertingManager,
  ) {
    for (const slot of OPERATIONS) {
      this.#dispatch.set(slot, resolveInvocableDispatcher(resource[slot], ctx, () => `${this.#label()}: '${slot}'`));
    }
    this.#started = new Date(timestampMillis(ctx.now())).toISOString();
  }

  #label(): string {
    return `${this.resource.kind ?? "AlertingHttp.Api"} "${this.resource.metadata?.name ?? ""}"`;
  }

  async #call<T>(slot: (typeof OPERATIONS)[number], inputs: Record<string, unknown>, call: Call): Promise<T> {
    return (await this.#dispatch.get(slot)!(inputs, call.ctx)) as T;
  }

  /** Mount contract, as `Http.Server` drives it: routes are declared on the mount's own scope. */
  register(app: App, prefix: string, requestScope: RequestScope): void {
    const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
    const serve = (
      method: string,
      path: string,
      handler: (call: Call) => Promise<Answer>,
      refuse: (error: unknown) => Answer = (error) => problemOf(failureOf(error)),
    ) =>
      app.route({
        method,
        url: `${base}/api/v2${path}`,
        handler: async (request, reply) => {
          let answer: Answer;
          try {
            const trace = requestScope.forRequest(request);
            const call: Call = {
              ctx: trace.context,
              actor: actorOf(trace.principal),
              query: new Query(request.query !== null && typeof request.query === "object" ? (request.query as Record<string, unknown>) : {}),
              request,
            };
            answer = await handler(call);
          } catch (error) {
            const failure = failureOf(error);
            answer = refuse(error);
            requestScope.forRequest(request).reject(error, { unclaimed: !isClassified(error) });
          }
          reply.code(answer.status);
          if (answer.body === undefined) return reply.send();
          return reply.header("content-type", answer.problem ? "application/problem+json" : "application/json").send(JSON.stringify(answer.body));
        },
      });
    const manager = (error: unknown) => managerAnswerOf(error);

    serve("POST", "/alerts", (call) => this.#postAlerts(call), manager);
    serve("GET", "/alerts", (call) => this.#alerts(call), manager);
    serve("GET", "/alerts/groups", (call) => this.#groups(call), manager);
    serve("GET", "/silences", (call) => this.#silences(call), manager);
    serve("POST", "/silences", (call) => this.#createSilence(call), manager);
    serve("GET", "/silence/:id", (call) => this.#silence(call), manager);
    serve("DELETE", "/silence/:id", (call) => this.#expireSilence(call), manager);
    serve("GET", "/receivers", (call) => this.#receivers(call), manager);
    serve("GET", "/status", async () => ({ status: 200, body: this.#status() }), manager);
    serve("POST", "/acknowledgements", (call) => this.#acknowledge("acknowledge", "acknowledged", call));
    serve("DELETE", "/acknowledgements", (call) => this.#acknowledge("unacknowledge", "unacknowledged", call));
    serve("DELETE", "/acknowledgements/:alert", (call) => this.#acknowledge("unacknowledge", "unacknowledged", call));
  }

  async #postAlerts(call: Call): Promise<Answer> {
    const body = call.request.body;
    if (!Array.isArray(body)) throw new Refusal(400, "the body must be a list of alerts");
    await this.#call("postAlerts", { alerts: body.map(postableAlert) }, call);
    return NO_BODY;
  }

  /** Whether an alert shows under the `active`, `silenced` and `inhibited` switches. */
  #shown(query: Query): (alert: AlertRecord) => boolean {
    const active = query.flag("active", true);
    const silenced = query.flag("silenced", true);
    const inhibited = query.flag("inhibited", true);
    return (alert) => {
      const { silencedBy, inhibitedBy } = alert.status;
      if (silencedBy.length === 0 && inhibitedBy.length === 0) return active;
      return (silencedBy.length > 0 && silenced) || (inhibitedBy.length > 0 && inhibited);
    };
  }

  async #alerts(call: Call): Promise<Answer> {
    const { query } = call;
    const filter = filterOf(query);
    const receiver = receiverFilter(query);
    const shown = this.#shown(query);
    const { alerts } = await this.#call<{ alerts: AlertRecord[] }>("listAlerts", { filter }, call);
    return { status: 200, body: alerts.filter((a) => shown(a) && receiver(a.receivers)).map(gettableAlert) };
  }

  async #groups(call: Call): Promise<Answer> {
    const { query } = call;
    const filter = filterOf(query);
    const receiver = receiverFilter(query);
    const shown = this.#shown(query);
    const { groups } = await this.#call<{ groups: { id: string; labels: Record<string, string>; receiver: string; alerts: AlertRecord[] }[] }>(
      "listAlertGroups",
      { filter },
      call,
    );
    const body = groups
      .filter((group) => receiver([group.receiver]))
      .map((group) => ({ id: group.id, labels: group.labels, receiver: { name: group.receiver }, alerts: group.alerts.filter(shown).map(gettableAlert) }))
      .filter((group) => group.alerts.length > 0);
    return { status: 200, body };
  }

  async #silences(call: Call): Promise<Answer> {
    const { silences } = await this.#call<{ silences: SilenceRecord[] }>("listSilences", { filter: filterOf(call.query) }, call);
    return { status: 200, body: silences.map(gettableSilence) };
  }

  async #silence(call: Call): Promise<Answer> {
    const id = call.request.params.id!;
    const { silences } = await this.#call<{ silences: SilenceRecord[] }>("listSilences", {}, call);
    const found = silences.find((s) => s.id === id);
    if (!found) throw new Refusal(404, `no silence ${id}`, "SILENCE_NOT_FOUND");
    return { status: 200, body: gettableSilence(found) };
  }

  async #createSilence(call: Call): Promise<Answer> {
    const body = bodyObject(call.request, "the silence");
    const matchers = wireMatchers(body.matchers, "matchers");
    const startsAt = instantField(body.startsAt, "startsAt", false);
    const endsAt = instantField(body.endsAt, "endsAt", true)!;
    if (typeof body.createdBy !== "string" || body.createdBy === "") throw new Refusal(400, "createdBy is required");
    if (typeof body.comment !== "string") throw new Refusal(400, "comment is required");
    const replaced = body.id;
    if (replaced !== undefined && typeof replaced !== "string") throw new Refusal(400, "id must be text");
    let previous: SilenceRecord | undefined;
    if (replaced !== undefined && replaced !== "") {
      const { silences } = await this.#call<{ silences: SilenceRecord[] }>("listSilences", {}, call);
      previous = silences.find((s) => s.id === replaced);
      if (!previous) throw new Refusal(404, `no silence ${replaced}`, "SILENCE_NOT_FOUND");
    }
    const created = await this.#call<{ id: string }>(
      "silence",
      { matchers, ...(startsAt ? { startsAt } : {}), endsAt, createdBy: body.createdBy, comment: body.comment },
      call,
    );
    if (previous && previous.status.state !== "expired") await this.#call("expireSilence", { id: previous.id }, call);
    return { status: 200, body: { silenceID: created.id } };
  }

  async #expireSilence(call: Call): Promise<Answer> {
    await this.#call("expireSilence", { id: call.request.params.id! }, call);
    return NO_BODY;
  }

  async #receivers(call: Call): Promise<Answer> {
    const names = this.manager.listReceivers
      ? await this.manager.listReceivers({ now: timestampMillis(this.ctx.now()), ...(call.ctx ? { ctx: call.ctx } : {}) })
      : [...new Set((await this.#call<{ alerts: AlertRecord[] }>("listAlerts", { resolved: true }, call)).alerts.flatMap((a) => a.receivers))].sort();
    return { status: 200, body: names.map((name) => ({ name })) };
  }

  #status() {
    return {
      cluster: { name: "", status: "disabled", peers: [] },
      versionInfo: { version: "", revision: "", branch: "", buildUser: "", buildDate: "", goVersion: "" },
      config: { original: "" },
      uptime: this.#started,
    };
  }

  async #acknowledge(slot: "acknowledge" | "unacknowledge", answered: string, call: Call): Promise<Answer> {
    const fromPath = call.request.params.alert;
    const body = fromPath === undefined && call.request.body !== undefined ? bodyObject(call.request, "the acknowledgement") : {};
    const alert = fromPath ?? body.alert ?? call.query.one("alert");
    const hasMatchers = body.matchers !== undefined;
    if ((alert === undefined) === !hasMatchers) throw new Refusal(400, "name exactly one of alert and matchers");
    if (alert !== undefined && typeof alert !== "string") throw new Refusal(400, "alert must be an alert id");
    if (body.comment !== undefined && typeof body.comment !== "string") throw new Refusal(400, "comment must be text");
    const result = await this.#call<Record<string, string[]>>(
      slot,
      {
        ...(alert === undefined ? { matchers: wireMatchers(body.matchers, "matchers") } : { alert }),
        actor: call.actor,
        ...(body.comment === undefined ? {} : { comment: body.comment }),
      },
      call,
    );
    return { status: 200, body: { [answered]: result[answered] } };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

/** Who a change is made by: the request's principal, else the system acting through this API. */
function actorOf(principal: Readonly<Record<string, unknown>> | null): { kind: "user" | "system"; id: string } {
  if (principal !== null && typeof principal.subject === "string" && principal.subject !== "") {
    return { kind: principal.kind === "user" ? "user" : "system", id: principal.subject };
  }
  return { kind: "system", id: "http" };
}

export async function create(resource: RoutesManifest, ctx: ResourceContext): Promise<Routes> {
  const manager = ctx.resolveRef(resource.manager, isAlertingManager, () => `${resource.kind ?? "AlertingHttp.Api"}: 'manager'`, "Alerting.Manager");
  return new Routes(resource, ctx, manager);
}
