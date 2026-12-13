/**
 * The Telo runner protocol: the client-facing `/v1` contract of a runner. The
 * README is the normative spec and `runner-protocol-schema.json` holds every
 * request, response, event and error shape; these types mirror the schema.
 * The Docker Engine subset a runner serves at `/v1/sessions/:id/engine` is
 * referenced by the README, not restated here.
 */

export { openUrlPort } from "./open-url-port.js";

/** A JSON Schema document, kept structurally open. */
export type JsonSchema = Record<string, unknown>;

/** The shape of one frame on a kernel's debug stream, which the debug wire
 *  format (`@telorun/debug-wire`) owns. A front relays it unjudged at
 *  `GET /v1/sessions/:id/apps/:app/debug`, so the protocol only needs its
 *  outline. */
export type DebugFrameShape = { kind?: string; timestamp: string; [key: string]: unknown };

// ---- Errors -----------------------------------------------------------------

/** A refusal member by member: where it is wrong and why. */
export interface ProblemError {
  /** A JSON Pointer beginning `/body`, `/query/<name>` or `/path/<parameter>`. */
  pointer: string;
  code: string;
  message: string;
}

/** The body of every refusal, served as `application/problem+json` (RFC 9457)
 *  and the deploy protocol's `Problem`. Clients read `code`, never `type` or
 *  `title`; a code may add extension members. */
export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  errors?: ProblemError[];
  [extension: string]: unknown;
}

/** `409 session_exists`: the owner's session of that workspace. */
export interface SessionExistsProblem extends Problem {
  code: "session_exists";
  sessionId: string;
}

/** `telo_version_unavailable`: the named telo version cannot be had. */
export interface TeloVersionUnavailableProblem extends Problem {
  code: "telo_version_unavailable";
  app: string;
  version: string;
  reason: string;
}

/** `428 terms_required`: the runner's current terms, to accept and retry. */
export interface TermsRequiredProblem extends Problem {
  code: "terms_required";
  terms: RunnerTerms;
}

/** HTTP header carrying the accepted terms version on `POST /v1/sessions`. */
export const ACCEPTED_TERMS_HEADER = "x-telo-accepted-terms";

// ---- Capabilities -----------------------------------------------------------

/** What a runner advertises on `GET /v1/capabilities`. */
export interface RunnerCapabilities {
  displayName: string;
  description: string;
  config: {
    /** A JSON Schema of the editable session config. */
    schema: JsonSchema;
    /** The config properties a request must leave out once it names a telo
     *  version. */
    supersededByTelo?: string[];
  };
  features: RunnerFeatures;
  terms?: RunnerTerms;
  /** Present when the runner accepts identity: its RFC 9728 metadata. */
  identity?: ProtectedResourceMetadata;
}

/** RFC 9728 protected-resource metadata, as far as a runner states it. */
export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  dpop_bound_access_tokens_required: true;
  dpop_signing_alg_values_supported: string[];
}

/** An operator-defined agreement; `version` is opaque. */
export interface RunnerTerms {
  version: string;
  title: string;
  body: string;
}

/** `tty` is one merged stream from a pty; `streams` keeps stdout and stderr
 *  apart. Chosen per Run. */
export type IoMode = "tty" | "streams";

export interface RunnerFeatures {
  io: IoMode[];
  ports: boolean;
  agents?: string[];
  teloVersions?: boolean;
  /** Present when the runner offers shares. */
  shares?: SharesFeature;
}

export interface SharesFeature {
  maxPerOwner: number;
  maxConnectedPerOwner: number;
  retentionSeconds: number;
}

/** `GET /v1/health`. */
export interface HealthResponse {
  ok: true;
  version: string;
}

// ---- Probe ------------------------------------------------------------------

/** The runner's own vocabulary; core checks only that it is an object. */
export type SessionConfig = Record<string, unknown>;
export type ProbeConfig = SessionConfig;

/** `POST /v1/probe`. */
export interface ProbeRequest {
  config?: ProbeConfig;
}

export interface ConfigIssue {
  path: string;
  message: string;
}

export type AvailabilityReport =
  | { status: "ready" }
  | { status: "needs-setup"; issues: ConfigIssue[] }
  | { status: "unavailable"; message: string; remediation?: string };

// ---- Sessions ---------------------------------------------------------------

/** The layer below the application protocol: what `protocol` held before the
 *  application protocol took the key. */
export type PortProtocol = "tcp" | "udp";

/** `local` is reachable only from the machine; a runner never exposes it. */
export type PortExposure = "network" | "local";

export interface PortMapping {
  port: number;
  /** The environment variable the port number is supplied to the app through. */
  env: string;
  /** The application protocol: an open token (`http`, `https`, `grpc`, `mqtt`, …).
   *  A runner exposes the tokens it knows and nothing else. */
  protocol: string;
  transport: PortProtocol;
  exposure: PortExposure;
  /** The hosts of the application's public addresses on this port. */
  publicHosts?: string[];
}

/** One idle application slot of a session, started by Run. */
export interface SessionAppSpec {
  /** Unique within the session; a DNS label. */
  name: string;
  /** Workspace-relative entry manifest. */
  entryRelativePath: string;
  ports?: PortMapping[];
  /** The telo release this app runs on. */
  telo?: string;
}

/** `POST /v1/sessions`. */
export interface CreateSessionRequest {
  workspace: string;
  agent?: string;
  apps: SessionAppSpec[];
  config?: SessionConfig;
}

/** The `201` answer to a create. */
export interface CreateSessionResponse {
  sessionId: string;
  streamUrl: string;
  createdAt: string;
}

/** One of the caller's sessions, as `GET /v1/sessions` lists it. */
export interface SessionSummary {
  sessionId: string;
  workspace: string;
  status: RunStatus["kind"];
  lastActiveAt: string;
}

/** `GET /v1/sessions`, newest activity first. */
export interface SessionList {
  sessions: SessionSummary[];
}

/** One app of the session document: its slot's state now. */
export interface SessionAppState {
  name: string;
  entryRelativePath: string;
  ports: PortMapping[];
  telo?: string;
  state: "pending" | "ready" | "running";
  runId?: string;
  io?: IoMode;
  generation: number;
}

/** `GET /v1/sessions/:id`. */
export interface SessionDocument {
  sessionId: string;
  workspace: string;
  status: RunStatus;
  agent: string | null;
  config: SessionConfig;
  apps: SessionAppState[];
  createdAt: string;
  lastActiveAt: string;
  suspendedAt: string | null;
}

/** `PUT /v1/sessions/:id/apps` answer (`202`). */
export interface SetAppsResponse {
  apps: string[];
}

/** `PUT /v1/sessions/:id/agent` body. */
export interface SetAgentRequest {
  name: string | null;
}

/** `PUT /v1/sessions/:id/agent` answer (`202`). */
export interface SetAgentResponse {
  agent: string | null;
}

/** `POST /v1/sessions/:id/apps/:app/run`. */
export interface RunAppRequest {
  env: Record<string, string>;
  io: IoMode;
  cols?: number;
  rows?: number;
}

/** `POST …/run` answer (`202`). */
export interface RunAppResponse {
  runId: string;
}

/** `POST …/stop` answer (`202`): `runId` is null when nothing was running. */
export interface StopAppResponse {
  runId: string | null;
}

/** `POST …/suspend` and `POST …/resume` answer (`202`). */
export interface SessionIdResponse {
  sessionId: string;
}

/** `POST …/reload` answer (`202`). */
export interface ReloadResponse {
  reloaded: string[];
}

/** `POST /v1/sessions/:id/io-tickets` body. */
export interface IoTicketRequest {
  app: string;
}

/** A single-use ticket for one app's byte channel, valid
 *  {@link IO_TICKET_TTL_MS}. `/io` takes it as `?ticket=`. */
export interface IoTicket {
  ticket: string;
  expiresAt: string;
}

export const IO_TICKET_TTL_MS = 30_000;

/** The names outside the workspace contract in every direction: never listed, and refused as any segment of a read, write or delete path. */
export const WORKSPACE_EXCLUDED_NAMES: readonly string[] = ["node_modules", ".telo", ".git"];

/** Close codes of the byte channel (`GET /v1/sessions/:id/io`). */
export const IO_CLOSE = {
  /** No `?ticket=`. */
  ticketRequired: 4401,
  /** An origin the front does not admit, or a ticket that is unknown, used,
   *  expired, or minted for another session or app. */
  forbidden: 4403,
  /** The session or the app is gone. */
  notFound: 4404,
  /** The session ended and nothing is left to replay. */
  ended: 4410,
} as const;

/** Which stream a byte-channel chunk came from. */
export type ByteStreamTag = "tty" | "stdout" | "stderr";

/** The stream byte of a byte-channel frame `[seq:4 BE][stream:1][payload]`. */
export const BYTE_STREAM_CODES: Readonly<Record<ByteStreamTag, number>> = { tty: 0, stdout: 1, stderr: 2 };

// ---- Workspace --------------------------------------------------------------

export interface WorkspaceFileEntry {
  path: string;
  hash: string;
}

export interface WorkspaceTree {
  files: WorkspaceFileEntry[];
}

/** An explicit write/delete list, so a deletion is expressible. */
export interface WorkspaceChangeSet {
  write?: Array<{ path: string; content: string; encoding?: "utf8" | "base64" }>;
  delete?: string[];
}

export interface WorkspaceApplyResult {
  written: number;
  deleted: number;
}

/** `GET /v1/sessions/:id/workspace/file`. */
export interface WorkspaceFileContent {
  content: string;
  size: number;
}

// ---- Status and events ------------------------------------------------------

/** A route family of a session's front: `workspace`, `io`, `debug`. An open
 *  token; a client ignores one it does not know. */
export type SessionFeature = string;

/** An environment variable name: `^[A-Za-z_][A-Za-z0-9_]*$`. */
export type EnvName = string;

export interface RunnerEndpoint {
  host: string;
  port: number;
  protocol: PortProtocol;
  /** Fully-qualified URL when a proxy or ingress fronts the endpoint. */
  url?: string;
  /** The per-session workload token, when the agent's catalog entry declares one. */
  token?: string;
}

/** Why a session's agent is unavailable. A client reads a code it does not
 *  know as `agent_start_failed`. */
export type AgentStatusCode =
  | "agent_port_conflict"
  | "agent_runtime_unavailable"
  | "agent_start_failed"
  | "agent_exited"
  | "agent_unanswered";

/** What is observed of the agent a session names. Its failures never fail the
 *  session: the session runs on without it. */
export type AgentStatus = {
  /** Process starts after the first since the agent was last started fresh. */
  restarts: number;
  /** The last ending of its process, kept across a restart: exactly one member. */
  ended?: { code: number } | { signal: string };
} & (
  | { state: "starting" | "available" }
  | {
      state: "unavailable";
      code: AgentStatusCode;
      /** The server's own fixed sentence for the cause, never the agent's output or machine detail: at most 1024 bytes, which is within the schema's 1024 characters. */
      reason: string;
    }
);

/** The SESSION's status, separate from how any one run ended. */
export type RunStatus =
  | { kind: "starting" }
  | {
      kind: "running";
      /** The origin of the session's front, which serves the workspace, the byte
       *  channel and each app's debug stream. */
      sessionUrl?: string;
      /** What the front serves; a client uses a route at `sessionUrl` only when it
       *  names it. */
      sessionFeatures?: SessionFeature[];
      endpoints?: RunnerEndpoint[];
      inspectUrl?: string;
      /** Present exactly when the session names an agent (on the status event). */
      agentStatus?: AgentStatus;
      /** The agent's endpoint, present exactly while `agentStatus.state` is `available`. */
      agent?: RunnerEndpoint;
    }
  | { kind: "suspended" }
  | { kind: "failed"; message: string }
  | { kind: "stopped" };

/** Terminal = the event stream and the byte channel close on it. */
export function isTerminal(status: RunStatus): boolean {
  return status.kind === "failed" || status.kind === "stopped";
}

export type RunPhase = "build" | "provision" | "boot";
export type ReachabilityState = "checking" | "reachable" | "unreachable";
export type RouteState = "pending" | "programmed" | "unprogrammed";
export type RunTrigger = "run" | "watch" | "manual";

export interface AppRunEnding {
  runId: string;
  code?: number;
  signal?: string;
  reason?: string;
}

export type AppState = { state: "ready"; ended?: AppRunEnding } | { state: "running"; runId: string };

export type RunOutcomeEvent =
  | {
      type: "run";
      app: string;
      generation: number;
      phase: "started";
      trigger: RunTrigger;
      telo?: string;
    }
  | {
      type: "run";
      app: string;
      generation: number;
      phase: "completed";
      code: number;
      durationMs?: number;
    }
  | { type: "run"; app: string; generation: number; phase: "failed"; reason: string };

/** A client treats a reach it does not know as `external`. */
export type OpenUrlReach = "port" | "public" | "unrouted" | "external";

/** One event of `GET /v1/sessions/:id/events`. Clients ignore types they do
 *  not know. Workload output never travels here (it goes over the byte
 *  channel), nor do debug frames (read at `sessionUrl`). */
export type RunEvent =
  | { type: "status"; status: RunStatus }
  | { type: "progress"; app?: string; phase: RunPhase; message: string; done?: boolean }
  | { type: "openUrl"; app: string; generation: number; url: string; reach: OpenUrlReach; port?: number }
  | ({ type: "app"; app: string } & AppState)
  | { type: "reachability"; app: string; port: number; state: ReachabilityState }
  /** `port` (and `app`) for an app port's host; neither for the session
   *  origin, whose `host` is `sessionUrl`'s. */
  | { type: "route"; app?: string; host: string; port?: number; state: RouteState; reason?: string }
  | RunOutcomeEvent
  | {
      type: "endpoints";
      app: string;
      added?: RunnerEndpoint[];
      removed?: RunnerEndpoint[];
      rejected?: Array<{ port: number; reason: string }>;
    };

// ---- Shares -----------------------------------------------------------------

/** `POST /v1/shares`: get or create by `name`. */
export interface CreateShareRequest {
  name: string;
  application: string;
}

/** The `201` (new) or `200` (existing) answer of `POST /v1/shares`. */
export interface Share {
  id: string;
  name: string;
  application: string;
  publicUrlTemplate: string;
  publicUrlSecondaryTemplate: string;
  tunnelUrl: string;
}

/** One share of `GET /v1/shares`. */
export interface ShareSummary {
  id: string;
  name: string;
  application: string;
  connected: boolean;
  lastActiveAt: string;
}

/** `GET /v1/shares`, newest activity first. */
export interface ShareList {
  shares: ShareSummary[];
}
