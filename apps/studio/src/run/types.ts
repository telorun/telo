import type { DebugFrame } from "@telorun/debug-wire";
import type { RunEvent as ProtocolRunEvent } from "@telorun/runner-protocol";
export {
  isTerminal,
  type AppRunEnding,
  type AppState,
  type ByteStreamTag,
  type ConfigIssue,
  type CreateSessionRequest,
  type IoMode,
  type PortMapping as SessionPort,
  type ReachabilityState as RunReachabilityState,
  type RouteState as RunRouteState,
  type RunAppRequest,
  type RunOutcomeEvent,
  type RunPhase,
  type RunStatus,
  type RunTrigger,
  type RunnerCapabilities,
  type RunnerEndpoint,
  type RunnerTerms,
  type SessionAppSpec,
  type SessionAppState,
  type SessionDocument,
  type SessionSummary as ListedSession,
  type WorkspaceChangeSet,
  type WorkspaceFileEntry,
} from "@telorun/runner-protocol";
import type {
  ConfigIssue,
  IoMode,
  SessionSummary as ListedSession,
  RunStatus,
  RunnerCapabilities,
  RunnerTerms,
  SessionAppSpec,
  SessionDocument,
  CreateSessionRequest,
  RunAppRequest,
  WorkspaceChangeSet,
  WorkspaceFileEntry,
  ByteStreamTag,
} from "@telorun/runner-protocol";
import type { RunnerCredentials } from "./runner-credentials";

/** A runner's refusal of one request, in its own words: `code` is the wire
 *  `error`, `message` what the runner said. */
export class RunnerRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "RunnerRefusal";
  }
}

/** Thrown when the runner cannot run an application of the set on the telo
 *  version it names. Nothing was changed; `reason` is the runner's own account
 *  of why, shown to the user as written. */
export class TeloVersionRefusedError extends Error {
  constructor(
    readonly code: "telo_version_unavailable" | "telo_version_unsupported",
    readonly version: string | undefined,
    readonly reason: string,
    readonly app?: string,
  ) {
    super(reason);
    this.name = "TeloVersionRefusedError";
  }
}

/** Thrown by a create when the runner refuses a session because its terms
 *  haven't been acknowledged (HTTP 428). Carries the runner's current terms so
 *  the caller can surface the gate and retry. */
export class TermsRequiredError extends Error {
  constructor(readonly terms: RunnerTerms) {
    super("Its terms must be accepted before running.");
    this.name = "TermsRequiredError";
  }
}

/** Thrown when the runner answers that it holds no such session for these
 *  credentials — retention removed it, or it was never this device's. Not a
 *  failure to report: the editor holds the workspace, so the caller creates a
 *  new session and seeds it. */
export class SessionGoneError extends Error {
  constructor() {
    super("The server no longer holds this session.");
    this.name = "SessionGoneError";
  }
}

/** A route family the session's front does not serve (`sessionFeatures`
 *  leaves it out): a front built before the feature shipped. */
export class SessionFrontUnavailableError extends Error {
  constructor(readonly family: string) {
    super(`This session's front does not serve '${family}'; suspend and resume the session to get a current one.`);
    this.name = "SessionFrontUnavailableError";
  }
}

/** A resume refused `409 session_target_unavailable`: the target the session
 *  lives on no longer takes sessions. Starting the workspace's session anew is
 *  the way out; `session` is the stranded one, deleted first. */
export class SessionTargetUnavailableError extends Error {
  constructor(
    readonly session: RunnerSession,
    message: string,
  ) {
    super(message);
    this.name = "SessionTargetUnavailableError";
  }
}

export type AvailabilityReport =
  | { status: "ready" }
  | { status: "needs-setup"; issues: ConfigIssue[] }
  | { status: "unavailable"; message: string; remediation?: string; action?: AvailabilityAction };

/** A user-invocable remedy carried on an `unavailable` report — signing in, or
 *  starting a session anew. `description` spells out the consequences of
 *  invoking it, shown beside the button before the user commits. */
export interface AvailabilityAction {
  label: string;
  description: string;
  run(): Promise<void>;
}

export type CreatedSession =
  | { kind: "created"; sessionId: string }
  /** The account already has a session for this workspace. */
  | { kind: "exists"; sessionId: string };

/** A control plane's runner protocol, at one address. */
export interface RunnerConnection {
  /** Where the `/v1` routes are: `<baseUrl>/v1/…`. */
  baseUrl: string;
  /** The control plane's address: the audience a sign-in token is asked for. */
  audience: string;
  /** The fetch the control plane and its session fronts are reached through:
   *  its pinned transport, else native. */
  fetch?: typeof fetch;
  /** What the runner protocol says of itself; null for one too old to say
   *  (HTTP 404). Throws for an unreachable host or a malformed answer. */
  capabilities(): Promise<RunnerCapabilities | null>;
  /** A session created for the account `credentials` names. */
  createSession(
    request: CreateSessionRequest,
    options: { acceptedTermsVersion?: string; credentials: RunnerCredentials },
  ): Promise<CreatedSession>;
  /** The account's sessions for `workspace`, most recently active first. */
  listSessions(workspace: string, credentials: RunnerCredentials): Promise<ListedSession[]>;
  /** The routes of one session, authorized by `credentials`. */
  session(sessionId: string, credentials: RunnerCredentials): RunnerSession;
}

/**
 * One session — a workspace — on its runner. Every method throws
 * `SessionGoneError` when the runner answers that it holds no such session,
 * `RunnerRefusal` for any other refusal, carrying the runner's own words.
 */
export interface RunnerSession {
  readonly id: string;
  read(): Promise<SessionDocument>;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  /** Deletes the session, its workload and storage; one already gone is
   *  deleted too. */
  delete(): Promise<void>;
  setApps(apps: SessionAppSpec[]): Promise<void>;
  setAgent(name: string | null): Promise<void>;
  /** Starts one app; resolves with the run's id. */
  runApp(app: string, request: RunAppRequest): Promise<string>;
  /** Asks for the app's live run to end; resolves with its id, or null when
   *  the runner runs nothing there. */
  stopApp(app: string): Promise<string | null>;
  /** Re-runs a live app with no file change. */
  reload(app: string): Promise<void>;
  workspaceTree(): Promise<WorkspaceFileEntry[]>;
  readWorkspaceFile(path: string): Promise<string>;
  applyWorkspace(changes: WorkspaceChangeSet): Promise<void>;
  /** The session's event stream: from its first event, and — opened again,
   *  as after a failed session is resumed — from where the last one ended.
   *  `onClosed` reports a stream that ended without being closed, in words. */
  subscribe(onEvent: (event: RunEvent) => void, onClosed: (reason: string) => void): () => void;
  /** One app's byte channel, from the output after `fromSeq`. */
  io(app: string, fromSeq: number): SequencedRunIo;
  /** One app's kernel debug stream at the session's front, carrying on from
   *  where the last one this front served ended; a dropped connection is
   *  opened again from there until it is closed. `onClosed` reports a stream
   *  that ended without being closed, in words; `notServed` is set when the
   *  front answered that it does not serve the app now (`404 unknown_app` or
   *  `host_unrouted`, before or after it served it), which is not an ending:
   *  the stream is opened again later. */
  debug(
    app: string,
    onFrame: (frame: DebugFrame) => void,
    onClosed: (reason: string, notServed?: boolean) => void,
  ): () => void;
}

export interface RunIoHandlers {
  onData(bytes: Uint8Array, stream: ByteStreamTag): void;
  onClose(reason: { code: number; clean: boolean }): void;
}

export interface RunIoConnection {
  send(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

export interface RunIo {
  /** Single-shot. Calling `open` more than once for the same `RunIo` is
   *  undefined — implementations may throw or return a no-op connection.
   *  Consumers (TerminalView) key on the `io` instance, so re-mounts pair
   *  with a fresh `RunIo` from the next run. */
  open(handlers: RunIoHandlers): RunIoConnection;
}

/** The highest byte-channel sequence a `RunIo` delivered, so the next run's
 *  channel starts after it. */
export interface SequencedRunIo extends RunIo {
  lastSeq(): number;
}

/** One frame of an app's kernel debug stream, read at the session's front
 *  (`GET …/apps/:app/debug`) and delivered beside the session's own events. */
export interface DebugFrameEvent {
  type: "debug";
  app: string;
  frame: DebugFrame;
}

/** What a session reports: the runner's event stream, plus each app's debug
 *  frames read at the session's front. */
export type RunEvent = ProtocolRunEvent | DebugFrameEvent;
