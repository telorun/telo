import type { DebugFrame } from "@telorun/debug-wire";
import { ACCEPTED_TERMS_HEADER } from "@telorun/runner-protocol";

import { transportFor, TransportError, type ControlPlaneTransport } from "../../../control-plane/control-plane-transport";
import { openFetchEventStream } from "../../../fetch-event-stream";
import { problemOf, problemWords } from "../../../problem-details";
import { challengeParam } from "../../identity-credentials";
import type { RunnerCredentials } from "../../runner-credentials";
import {
  RunnerRefusal,
  SessionFrontUnavailableError,
  SessionGoneError,
  TeloVersionRefusedError,
  TermsRequiredError,
  type CreatedSession,
  type ListedSession,
  type RunnerCapabilities,
  type RunnerConnection,
  type RunnerEndpoint,
  type RunnerSession,
  type RunnerTerms,
  type RunStatus,
  type SessionDocument,
  type WorkspaceChangeSet,
  type WorkspaceFileEntry,
} from "../../types";
import { makeHttpRunnerIo } from "./io-client";
import { resolveRunnerAddress } from "./runner-address";
import { openSessionEvents } from "./sse-client";

const HEALTH_TIMEOUT_MS = 2_000;
/** Workspace writes and reloads travel to the container and back, so they get a
 *  budget of their own rather than the health probe's. */
const WORKSPACE_TIMEOUT_MS = 30_000;
/** Every request body a session's front takes is bounded at 64 MiB; a
 *  workspace change set is split under it. */
export const WORKSPACE_BODY_BYTES = 67_108_864;

/** How long a session may take to start, resume or take a change. */
const START_TIMEOUT_MS = 120_000;

/**
 * The runner protocol of the control plane at `address`: every request and
 * socket goes through that address's transport (`transportFor`) — the desktop
 * shell's for a control plane it pins to a private CA, else direct — and is
 * authorized through the session's credentials. The routes are where the
 * control plane's discovery says (`Discovery.runner`), and its address is the
 * sign-in audience.
 */
export async function connectRunnerAt(address: string): Promise<RunnerConnection> {
  const transport = await transportFor(address);
  const { base, audience } = await resolveRunnerAddress(address, transport.fetch);
  return createConnection(base, audience, START_TIMEOUT_MS, transport);
}

/** What the runner protocol at `base` says of itself; null for one too old to say. */
async function capabilitiesAt(transport: ControlPlaneTransport, base: string, audience: string): Promise<RunnerCapabilities | null> {
  let res: Response;
  try {
    res = await fetchWithTimeout(transport.fetch, `${base}/v1/capabilities`, { method: "GET" }, HEALTH_TIMEOUT_MS);
  } catch (err) {
    throw new Error(`Couldn't reach ${audience}${transportReason(err)}`);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${audience} answered HTTP ${res.status} when asked what it runs.`);
  try {
    return (await res.json()) as RunnerCapabilities;
  } catch {
    throw new Error(`${audience} answered something Studio cannot read when asked what it runs.`);
  }
}

function createConnection(
  base: string,
  audience: string,
  startTimeoutMs: number,
  transport: ControlPlaneTransport,
): RunnerConnection {
  return {
    baseUrl: base,
    audience,
    fetch: transport.fetch,
    capabilities: () => capabilitiesAt(transport, base, audience),
    async createSession(request, { acceptedTermsVersion, credentials }): Promise<CreatedSession> {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (acceptedTermsVersion) headers[ACCEPTED_TERMS_HEADER] = acceptedTermsVersion;
      const res = await authorizedFetch(
        transport,
        base,
        credentials,
        "POST",
        "/v1/sessions",
        {
          headers,
          body: JSON.stringify({
            workspace: request.workspace,
            apps: request.apps,
            config: {},
            ...(request.agent ? { agent: request.agent } : {}),
          }),
        },
        startTimeoutMs,
        "create the session",
      );
      if (res.status === 201) {
        const body = (await res.json()) as { sessionId: string };
        return { kind: "created", sessionId: body.sessionId };
      }
      const refusal = await refusalOf(res, "create the session");
      if (refusal instanceof RunnerRefusal && refusal.code === "session_exists") {
        const existing = refusal.body.sessionId;
        if (typeof existing === "string") return { kind: "exists", sessionId: existing };
      }
      throw refusal;
    },

    async listSessions(workspace, credentials): Promise<ListedSession[]> {
      const res = await authorizedFetch(
        transport,
        base,
        credentials,
        "GET",
        "/v1/sessions",
        { query: `workspace=${encodeURIComponent(workspace)}` },
        WORKSPACE_TIMEOUT_MS,
        "list your sessions",
      );
      if (!res.ok) throw await refusalOf(res, "list your sessions");
      const body = (await res.json()) as { sessions?: unknown };
      if (!Array.isArray(body.sessions)) throw new Error(`${audience} listed no sessions array.`);
      return body.sessions.filter(
        (s): s is ListedSession =>
          typeof s === "object" && s !== null && typeof (s as ListedSession).sessionId === "string",
      );
    },

    session(sessionId, credentials): RunnerSession {
      return createSession(base, sessionId, credentials, startTimeoutMs, transport);
    },
  };
}

/** The session's front as its `running` status names it: `null` while the
 *  runner is its own front (no `sessionUrl`). */
interface SessionFront {
  origin: string;
  features: readonly string[];
}

function frontOf(status: RunStatus): SessionFront | null {
  if (status.kind !== "running" || !status.sessionUrl) return null;
  return { origin: new URL(status.sessionUrl).origin, features: status.sessionFeatures ?? [] };
}

function createSession(
  base: string,
  sessionId: string,
  credentials: RunnerCredentials,
  startTimeoutMs: number,
  transport: ControlPlaneTransport,
): RunnerSession {
  const path = `/v1/sessions/${encodeURIComponent(sessionId)}`;
  // Where this session's event stream got to, across the streams opened on it.
  const cursor = { value: 0 };
  // Each app's debug stream cursor, for as long as one front serves them.
  const debugCursors = new Map<string, { value: number }>();
  let front: SessionFront | null = null;
  const noteStatus = (status: RunStatus): void => {
    if (status.kind !== "running") return;
    const next = frontOf(status);
    if (next?.origin !== front?.origin) debugCursors.clear();
    front = next;
  };

  const call = async (
    method: string,
    route: string,
    what: string,
    init: { body?: unknown; query?: string; timeoutMs?: number } = {},
  ): Promise<Response> => {
    const res = await authorizedFetch(
      transport,
      base,
      credentials,
      method,
      `${path}${route}`,
      {
        ...(init.query ? { query: init.query } : {}),
        ...(init.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) }
          : {}),
      },
      init.timeoutMs ?? WORKSPACE_TIMEOUT_MS,
      what,
    );
    if (!res.ok) throw await refusalOf(res, what, { sessionRoute: true });
    return res;
  };

  /** Where a route of one family is served, with the credentials for there:
   *  the session's front when its status names one — only for a family it
   *  says it serves — else the runner itself. */
  const at = (family: string): { origin: string; credentials: RunnerCredentials } => {
    if (!front) return { origin: base, credentials };
    if (!front.features.includes(family)) throw new SessionFrontUnavailableError(family);
    const there = credentials.at?.(front.origin);
    if (!there) {
      throw new Error(`This session's front (${front.origin}) takes a sign-in for its own address, which this credential cannot give.`);
    }
    return { origin: front.origin, credentials: there };
  };

  const frontCall = async (
    family: string,
    method: string,
    route: string,
    what: string,
    init: { body?: unknown; query?: string } = {},
  ): Promise<Response> => {
    const target = at(family);
    const res = await authorizedFetch(
      transport,
      target.origin,
      target.credentials,
      method,
      `${path}${route}`,
      {
        ...(init.query ? { query: init.query } : {}),
        ...(init.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) }
          : {}),
      },
      WORKSPACE_TIMEOUT_MS,
      what,
    );
    if (!res.ok) throw await refusalOf(res, what, { sessionRoute: true });
    return res;
  };

  return {
    id: sessionId,

    async read(): Promise<SessionDocument> {
      const res = await call("GET", "", "read the session");
      const doc = (await res.json()) as SessionDocument;
      noteStatus(doc.status);
      return { ...doc, status: fillEndpointHost(doc.status, base) };
    },
    async resume() {
      await call("POST", "/resume", "resume the session", { timeoutMs: startTimeoutMs });
    },
    async suspend() {
      await call("POST", "/suspend", "suspend the session");
    },
    async delete() {
      try {
        await call("DELETE", "", "delete the session");
      } catch (err) {
        if (!(err instanceof SessionGoneError)) throw err;
      }
    },
    async setApps(apps) {
      await call("PUT", "/apps", "change the session's applications", {
        body: { apps },
        timeoutMs: startTimeoutMs,
      });
    },
    async setAgent(name) {
      await call("PUT", "/agent", "change the session's agent", { body: { name }, timeoutMs: startTimeoutMs });
    },
    async runApp(app, request) {
      const res = await call("POST", `/apps/${encodeURIComponent(app)}/run`, `run '${app}'`, {
        body: request,
        timeoutMs: startTimeoutMs,
      });
      const { runId } = (await res.json()) as { runId: string };
      return runId;
    },
    async stopApp(app) {
      const res = await call("POST", `/apps/${encodeURIComponent(app)}/stop`, `stop '${app}'`);
      const { runId } = (await res.json()) as { runId: string | null };
      return runId;
    },
    async reload(app) {
      await call("POST", "/reload", `reload '${app}'`, { query: `app=${encodeURIComponent(app)}` });
    },
    async workspaceTree(): Promise<WorkspaceFileEntry[]> {
      const res = await frontCall("workspace", "GET", "/workspace", "read the workspace");
      const body = (await res.json()) as { files?: WorkspaceFileEntry[] };
      // No list is not an empty workspace: read as one, the sync would delete
      // the editor's files.
      if (!Array.isArray(body.files)) {
        throw new Error("Couldn't read the workspace — the server returned no file list.");
      }
      return body.files;
    },
    async readWorkspaceFile(file: string): Promise<string> {
      const res = await frontCall("workspace", "GET", "/workspace/file", `read '${file}'`, {
        query: `path=${encodeURIComponent(file)}`,
      });
      const body = (await res.json()) as { content?: unknown };
      return typeof body.content === "string" ? body.content : "";
    },
    async applyWorkspace(changes: WorkspaceChangeSet) {
      for (const part of splitChangeSet(changes, WORKSPACE_BODY_BYTES)) {
        await frontCall("workspace", "POST", "/workspace", "sync the workspace", { body: part });
      }
    },
    subscribe(onEvent, onClosed) {
      const stream = openSessionEvents({
        url: `${base}${path}/events`,
        fetch: transport.fetch,
        credentials,
        cursor,
        onEvent: (event) => {
          if (event.type !== "status") return onEvent(event);
          noteStatus(event.status);
          onEvent({ ...event, status: fillEndpointHost(event.status, base) });
        },
        onClosed,
      });
      return () => stream.close();
    },
    io(app, fromSeq) {
      const target = at("io");
      return makeHttpRunnerIo({
        url: `${target.origin.replace(/^http(s?):/i, "ws$1:")}${path}/io`,
        socket: transport.socket,
        fromSeq,
        async ticket() {
          const res = await frontCall("io", "POST", "/io-tickets", `open '${app}'s terminal`, { body: { app } });
          const { ticket } = (await res.json()) as { ticket: string };
          return ticket;
        },
      });
    },
    debug(app, onFrame, onClosed) {
      let target: { origin: string; credentials: RunnerCredentials };
      try {
        target = at("debug");
      } catch (err) {
        onClosed(err instanceof Error ? err.message : String(err));
        return () => undefined;
      }
      const url = `${target.origin}${path}/apps/${encodeURIComponent(app)}/debug`;
      let appCursor = debugCursors.get(app);
      if (!appCursor) {
        appCursor = { value: 0 };
        debugCursors.set(app, appCursor);
      }
      const cursorOf = appCursor;
      const stream = openFetchEventStream({
        // Closed by the session once the stream is no longer wanted.
        giveUpAfter: Number.POSITIVE_INFINITY,
        async connect(signal) {
          const open = async () => {
            const sent = await target.credentials.headers({ method: "GET", url });
            const res = await transport.fetch(url, {
              headers: {
                ...sent,
                accept: "text/event-stream",
                ...(cursorOf.value > 0 ? { "last-event-id": String(cursorOf.value) } : {}),
              },
              signal,
            });
            return { res, sent };
          };
          let { res, sent } = await open();
          if (!res.ok && target.credentials.retry && (await target.credentials.retry(res, sent))) {
            await res.body?.cancel();
            res = (await open()).res;
          }
          return res;
        },
        onFrame(frame) {
          if (frame.id !== undefined) {
            const id = Number.parseInt(frame.id, 10);
            if (Number.isFinite(id)) {
              if (id <= cursorOf.value) return false;
              cursorOf.value = id;
            }
          }
          if (frame.data === "") return false;
          onFrame(JSON.parse(frame.data) as DebugFrame);
          return false;
        },
        async onRefused(res) {
          const refusal = await refusalOf(res, `read '${app}'s debug stream`, { sessionRoute: true });
          // The front does not serve the app now, or nothing routes its origin: not an ending.
          const notServed =
            refusal instanceof RunnerRefusal &&
            refusal.status === 404 &&
            (refusal.code === "unknown_app" || refusal.code === "host_unrouted");
          onClosed(refusal.message, notServed);
        },
        onFailure(failure) {
          onClosed(
            failure.kind === "lost"
              ? `'${app}'s debug stream was lost.`
              : `'${app}'s debug stream failed: ${failure.cause instanceof Error ? failure.cause.message : String(failure.cause)}`,
          );
        },
      });
      return () => stream.close();
    },
  };
}

/**
 * A change set as requests whose bodies stay under `bound` bytes: writes in
 * order, the deletes with the last part. A single file that cannot fit is
 * refused before anything is sent, naming it.
 */
export function splitChangeSet(changes: WorkspaceChangeSet, bound: number): WorkspaceChangeSet[] {
  const encoder = new TextEncoder();
  const size = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
  const deletes = changes.delete ?? [];
  const envelope = size({ write: [], delete: [] });
  const deletesSize = deletes.reduce((sum, path) => sum + size(path) + 1, 0);
  if (envelope + deletesSize > bound) {
    throw new Error(`The workspace change deletes more paths than fit in one ${bound}-byte request.`);
  }
  const parts: WorkspaceChangeSet[] = [];
  let current: NonNullable<WorkspaceChangeSet["write"]> = [];
  let currentSize = envelope;
  for (const entry of changes.write ?? []) {
    const entrySize = size(entry) + 1;
    if (envelope + entrySize > bound) {
      throw new Error(
        `'${entry.path}' is ${Math.ceil(entrySize / 1_048_576)} MiB, more than a session takes in one request (${bound / 1_048_576} MiB).`,
      );
    }
    if (currentSize + entrySize > bound) {
      parts.push({ write: current });
      current = [];
      currentSize = envelope;
    }
    current.push(entry);
    currentSize += entrySize;
  }
  if (currentSize + deletesSize > bound) {
    parts.push({ write: current });
    current = [];
  }
  const last: WorkspaceChangeSet = {};
  if (current.length > 0) last.write = current;
  if (deletes.length > 0) last.delete = deletes;
  if (last.write || last.delete || parts.length === 0) parts.push(last);
  return parts;
}

/**
 * The error a refused request stands for, read by the Problem's `code`. On a
 * session route a `404 not_found` is the session gone for these credentials,
 * which the caller answers by creating a new one.
 */
async function refusalOf(
  res: Response,
  what: string,
  options: { sessionRoute?: boolean } = {},
): Promise<Error> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // fall through to the status and the challenge
  }
  const problem = problemOf(res.status, body);
  if (res.status === 428 && problem?.code === "terms_required" && problem.terms) {
    return new TermsRequiredError(problem.terms as RunnerTerms);
  }
  if (options.sessionRoute && res.status === 404 && problem?.code === "not_found") return new SessionGoneError();
  const challenge = res.headers.get("www-authenticate");
  const code = problem?.code ?? (challenge ? challengeParam(challenge, "error") : null) ?? `http_${res.status}`;
  const said = (problem ? problemWords(problem) : null) ?? (challenge ? challengeParam(challenge, "error_description") : null);
  const extensions: Record<string, unknown> = { ...(problem ?? {}) };
  if (code === "identity_provider_unavailable") {
    return new RunnerRefusal(
      res.status,
      code,
      `The server cannot reach the identity provider to check your sign-in${said ? `: ${said}` : ""}. Try again.`,
      extensions,
    );
  }
  if (code === "session_auth_required") {
    return new RunnerRefusal(res.status, code, `Sessions here are held only for a signed-in account: sign in first${said ? ` (${said})` : "."}`, extensions);
  }
  if (code === "invalid_token" || code === "invalid_dpop_proof") {
    return new RunnerRefusal(
      res.status,
      code,
      `The server refused your sign-in (${code})${said ? `: ${said}` : "."}`,
      extensions,
    );
  }
  const message = said ?? `Couldn't ${what} — the server returned HTTP ${res.status}.`;
  if (code === "telo_version_unavailable" || code === "telo_version_unsupported") {
    return new TeloVersionRefusedError(
      code,
      typeof problem?.version === "string" ? problem.version : undefined,
      typeof problem?.reason === "string" ? problem.reason : message,
      typeof problem?.app === "string" ? problem.app : undefined,
    );
  }
  const retryAfter = Number.parseInt(res.headers.get("retry-after") ?? "", 10);
  if (code === "overloaded" && Number.isFinite(retryAfter)) {
    return new RunnerRefusal(res.status, code, `${message} Try again in ${retryAfter} s.`, { ...extensions, retryAfter });
  }
  return new RunnerRefusal(res.status, code, message, extensions);
}

/**
 * One request authorized by `credentials` (none: unauthenticated). Headers are
 * asked per attempt, and a refusal the credentials can repair — an expired
 * token — is tried once more with new ones. A credential that cannot be had
 * fails in its own words; only a request that never got an answer is
 * "couldn't reach".
 */
async function authorizedFetch(
  transport: ControlPlaneTransport,
  base: string,
  credentials: RunnerCredentials | undefined,
  method: string,
  route: string,
  init: { headers?: Record<string, string>; body?: string; query?: string },
  timeoutMs: number,
  what: string,
): Promise<Response> {
  const url = base + route;
  const attempt = async (): Promise<{ response: Response; authorization: Record<string, string> }> => {
    const authorization = credentials ? await credentials.headers({ method, url }) : {};
    try {
      const response = await fetchWithTimeout(
        transport.fetch,
        init.query ? `${url}?${init.query}` : url,
        {
          method,
          headers: { ...authorization, ...init.headers },
          ...(init.body !== undefined ? { body: init.body } : {}),
        },
        timeoutMs,
      );
      return { response, authorization };
    } catch (err) {
      throw new Error(`Couldn't reach ${base} to ${what}${transportReason(err)}`);
    }
  };
  const first = await attempt();
  if (first.response.ok || !credentials?.retry || !(await credentials.retry(first.response, first.authorization))) {
    return first.response;
  }
  await first.response.body?.cancel();
  return (await attempt()).response;
}

function fetchWithTimeout(fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetchImpl(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

/** What ends an unreachable message: the shell's reason for a request its
 *  transport could not carry (a certificate the pinned CA does not vouch
 *  for), nothing for a direct one, whose browser says nothing more. */
function transportReason(err: unknown): string {
  return err instanceof TransportError ? `: ${err.message}` : ".";
}

/** Recovers the hostname from the dialled baseUrl to fill host-less endpoints
 *  announced by the `running` status (the runner can't know which hostname the
 *  client used). Endpoints that already carry an absolute `url` are untouched. */
function extractHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname || "localhost";
  } catch {
    return "localhost";
  }
}

function fillEndpointHost(status: RunStatus, baseUrl: string): RunStatus {
  if (status.kind !== "running") return status;
  const runnerHost = extractHost(baseUrl);
  // The runner knows the port it published and not the hostname this client
  // reached it by, so an empty host is its way of saying "yours". True of the
  // agent's endpoint for exactly the same reason as an app's.
  const fill = (e: RunnerEndpoint): RunnerEndpoint =>
    e.host === "" ? { ...e, host: runnerHost } : e;
  // The agent's endpoint is dialled, not rendered, so it is completed to a URL
  // here rather than composed by every consumer. The scheme comes from the base
  // URL this client actually reached the runner on — the desktop shell's own
  // page protocol says nothing about how the runner is served.
  const dialable = (e: RunnerEndpoint): RunnerEndpoint => {
    const filled = fill(e);
    if (filled.url) return filled;
    let scheme = "http";
    try {
      scheme = new URL(baseUrl).protocol.replace(/:$/, "") || "http";
    } catch {
      // A malformed base URL is already surfaced by every other request; the
      // default keeps this from throwing on the status path.
    }
    return { ...filled, url: `${scheme}://${filled.host}:${filled.port}` };
  };
  return {
    ...status,
    ...(status.endpoints ? { endpoints: status.endpoints.map(fill) } : {}),
    ...(status.agent ? { agent: dialable(status.agent) } : {}),
  };
}
