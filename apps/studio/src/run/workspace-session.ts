import { sessionWorkspace } from "../agent/agent-workspace";
import { agentView, type AgentView } from "../agent/agent-notice";
import { seedDelta } from "../agent/sync";
import type { AgentWorkspace, WorkspaceBridge } from "../agent/types";
import type { RunnerCredentials } from "./runner-credentials";
import { BUSY_RETRY_MS, isSessionBusy } from "./busy-retry";
import { runnerIdentityEligibility } from "./runner-identity";
import { appSetStep, sameAppSet } from "./session-apps";
import type { SessionControlPlane } from "./session-control-plane";
import { resolveSession, resumeSession } from "./session-resolution";
import {
  RunnerRefusal,
  SessionGoneError,
  SessionTargetUnavailableError,
  TeloVersionRefusedError,
  TermsRequiredError,
  type IoMode,
  type RunAppRequest,
  type RunEvent,
  type RunnerCapabilities,
  type RunnerEndpoint,
  type RunnerSession,
  type RunnerTerms,
  type RunRouteState,
  type RunStatus,
  type SequencedRunIo,
  type SessionAppSpec,
} from "./types";
import type { BoundSessionEntry } from "./workspace-session-entry";

/** The runner catalog name of the authoring agent, asked for as a session's
 *  co-resident agent in Agent mode. */
export const AGENT_APP_NAME = "authoring-agent";

/** One app's slot in the session, as its `app` events last said. */
export interface AppSlot {
  state: "pending" | "ready" | "running";
  runId?: string;
}

/** Why a Run waits instead of starting, in words the dock shows. */
export type RunWait =
  | "session" // the session is not up yet
  | "app-set" // the app is not in the session's applied set yet
  | "turn" // the set waits for the agent's turn to end
  | "app"; // the app's container is not ready yet

export interface WorkspaceSessionState {
  /** What the control plane said of itself, once asked; null for one too
   *  old to say. */
  capabilities: RunnerCapabilities | null;
  /** Whether the control plane offers the agent as a co-resident one; null
   *  until known. */
  agentOffered: boolean | null;
  /** `signed-out` while no one is signed in to the control plane, when
   *  nothing is contacted; `connecting` while the session is found or created;
   *  `terms` while its agreement waits to be accepted; `live` once there is a
   *  session; `failed` when none could be had, with `problem` saying why. */
  phase: "signed-out" | "connecting" | "terms" | "live" | "failed";
  /** The control plane this session belongs to (its binding's key): a state
   *  may outlive a switch by a render. */
  controlPlaneKey: string;
  problem: string | null;
  terms: RunnerTerms | null;
  sessionId: string | null;
  /** The session's own status, from its event stream. */
  status: RunStatus | null;
  /** The last session-wide progress message while it comes up. */
  progress: string | null;
  /** Why the workspace's files could not be pushed into the session; set until
   *  the next write or a retry, which is the only thing that tries again. */
  syncProblem: string | null;
  /** The app set the session holds, by name. */
  applied: ReadonlySet<string>;
  /** Whether the desired set differs from the applied one, and why it is not
   *  applied yet. */
  appSet: { pending: "none" | "turn" | "session" | "applying"; problem: string | null };
  slots: ReadonlyMap<string, AppSlot>;
  /** Apps with a Run waiting, and what each waits for. */
  waiting: ReadonlyMap<string, RunWait>;
  /** Where the co-resident agent answers, once the session reports it. */
  agent: RunnerEndpoint | null;
  /** Why a running session in Agent mode has no agent to reach — its change
   *  was refused; null otherwise. */
  agentUnavailable: string | null;
  /** What the session reports of its agent while in Agent mode; null when the
   *  session names none or a change to it is still settling. */
  agentView: AgentView | null;
  inspectUrl: string | null;
  endpoints: RunnerEndpoint[];
  /** The session's target no longer takes sessions: `startAnew` deletes it and
   *  creates the workspace's session again. */
  targetUnavailable: boolean;
}

/** A control plane sign-in, as sessions and deploys use it. */
export interface WorkspaceIdentity {
  /** The control plane's issuer. */
  issuer: string;
  /** Credentials for the audience `resource`: the control plane's address,
   *  or a session's front. */
  credentials(resource: string): RunnerCredentials;
}

export interface WorkspaceSessionOptions {
  workspaceKey: string;
  entry: BoundSessionEntry;
  /** The control plane the entry binds the workspace to. */
  controlPlane: SessionControlPlane;
  /** Agent mode asks for the co-resident agent; Manual for none. */
  mode: "agent" | "manual";
  /** Whether the user accepted these terms on this control plane. */
  termsAccepted(terms: RunnerTerms): boolean;
  /** Persist the workspace's entry after the session it names changed. */
  saveEntry(entry: BoundSessionEntry): void;
  /** The editor's side of the workspace, which seeds the session. */
  bridge: WorkspaceBridge;
  listener: {
    changed(): void;
    event(event: RunEvent): void;
    /** A run the session's own set or agent change ended. */
    runLost(app: string, runId: string): void;
    /** An app that was running when the pod was recreated is ready again. */
    rerun(app: string): void;
    /** A seed or save could not reach the session. */
    syncFailed(message: string): void;
  };
}

interface QueuedRun {
  request: RunAppRequest;
  resolve(runId: string): void;
  reject(err: Error): void;
}

/** Thrown to a queued Run that was withdrawn before it started. */
export class RunWithdrawnError extends Error {
  constructor() {
    super("The run was withdrawn before it started.");
    this.name = "RunWithdrawnError";
  }
}

/** Ends a create still waiting for the app set when the session is let go of. */
class SessionDisposedError extends Error {
  constructor() {
    super("The workspace's session was let go of before it was created.");
    this.name = "SessionDisposedError";
  }
}

function teloRefusal(err: TeloVersionRefusedError): string {
  const subject = err.version ? `Telo ${err.version}` : "This telo version";
  return `${err.app ? `'${err.app}': ` : ""}${subject} cannot be run here: ${err.reason}`;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * A workspace's session on its control plane, held for as long as the workspace is open in
 * Agent or Manual mode: found or created when it opens, resumed when it was
 * suspended, seeded from the editor, kept to the workspace's app set, and
 * suspended when the workspace closes.
 */
export class WorkspaceSession {
  private readonly options: WorkspaceSessionOptions;
  private entry: BoundSessionEntry;
  private session: RunnerSession | null = null;
  private workspaceSurface: AgentWorkspace | null = null;
  private unsubscribe: (() => void) | null = null;
  private disposed = false;

  private phase: WorkspaceSessionState["phase"] = "connecting";
  private problem: string | null = null;
  private terms: RunnerTerms | null = null;
  private status: RunStatus | null = null;
  private progress: string | null = null;

  private applied: SessionAppSpec[] = [];
  private desired: SessionAppSpec[] | null = null;
  private desiredSettled = false;
  /** Whether the desired set names telo versions; it is sent only when that
   *  matches what the runner said of itself. */
  private desiredVersioned = false;
  /** Woken whenever the desired set changes, which a create waits on. */
  private desiredWaiters: Array<() => void> = [];
  private turnActive = false;
  private applying = false;
  /** A Run's resume is in flight; a second waits on it. */
  private resuming = false;
  private setProblem: string | null = null;
  /** The last set the runner refused, not sent again until the set changes. */
  private refusedSet: SessionAppSpec[] | null = null;
  private capabilities: RunnerCapabilities | null = null;
  private capabilitiesRead = false;
  private connectedBaseUrl: string | null = null;
  private connectedFetch: typeof fetch | null = null;
  private mode: "agent" | "manual";
  private acceptedTerms: string | undefined;
  private agentApplied: string | null = null;
  private agentWanted: string | null = null;
  /** Why the agent this mode wants could not be applied. */
  private agentProblem: string | null = null;
  /** An agent change was accepted and the status it brings is still to come. */
  private agentAwaitingStatus = false;
  /** A `session_busy` answer holds set and agent changes until this fires. */
  private busyTimer: ReturnType<typeof setTimeout> | null = null;
  private busyAttempts = 0;

  private readonly slots = new Map<string, AppSlot>();
  private readonly queued = new Map<string, QueuedRun>();
  /** Apps whose run a recreation ended, to start again once they are ready. */
  private readonly rerun = new Set<string>();
  /** Runs live when a set or agent change was sent, which may end them, with
   *  their app and whether a run it ends is started again; forgotten once the
   *  runner reports the ending or the app's new slot. */
  private readonly replaced = new Map<string, { app: string; rerun: boolean }>();
  /** The run each app's Stop asked to end. */
  private readonly stopping = new Map<string, string>();
  /** Apps whose slot is being read from the session's document. */
  private readonly checkingSlots = new Set<string>();
  /** Runs a waiting Run was settled as: live already, not started by it. */
  private readonly joined = new Set<string>();

  /** A session whose resume its target refused for good, kept to delete it. */
  private stranded: RunnerSession | null = null;
  /** Each app's open debug stream at the session's front. */
  private readonly debugStreams = new Map<string, { close(): void }>();
  /** Apps whose debug stream ended under a running session: opened again only
   *  once the session is running anew. */
  private readonly debugEnded = new Set<string>();
  /** The session origin's last `route` state; null while none was told since
   *  the session last left `running`. */
  private originRoute: RunRouteState | null = null;

  private seeded = false;
  private seeding: Promise<void> | null = null;
  private syncAgain = false;
  private seedFailure: string | null = null;
  private snapshot: WorkspaceSessionState;

  constructor(options: WorkspaceSessionOptions) {
    this.options = options;
    this.entry = options.entry;
    this.mode = options.mode;
    this.snapshot = this.compose();
  }

  get state(): WorkspaceSessionState {
    return this.snapshot;
  }

  /** The session's workspace surface while it is running: the co-resident
   *  agent reads and writes the same files through it. */
  get workspace(): AgentWorkspace | null {
    return this.status?.kind === "running" ? this.workspaceSurface : null;
  }

  /** Accept the runner's terms the session waits on, and carry on opening. */
  acceptTerms(version: string): void {
    this.acceptedTerms = version;
    void this.open();
  }

  /** Delete the session its target no longer takes and create the
   *  workspace's session anew: its app data and agent conversation go with
   *  it, the workspace's files are the editor's and are seeded again. */
  async startAnew(): Promise<void> {
    const stranded = this.stranded;
    if (!stranded || this.disposed) return;
    await stranded.delete();
    this.stranded = null;
    this.session = null;
    this.keep(null);
    await this.open();
  }

  /** Find or create the session: connect, ask the control plane what it
   *  offers, wait for its terms when they are not accepted yet, then resolve
   *  the session. Signed out, nothing is contacted. */
  async open(): Promise<void> {
    if (this.disposed) return;
    this.seedFailure = null;
    const connect = this.options.controlPlane.connect;
    if (!connect) {
      this.phase = "signed-out";
      this.problem = `Sign in to ${this.options.controlPlane.name} to run this workspace.`;
      this.changed();
      return;
    }
    this.phase = "connecting";
    this.problem = null;
    this.terms = null;
    this.stranded = null;
    this.closeDebugStreams();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.changed();
    try {
      // Connected first: the local stack is started (and signed in to) here,
      // and answers nothing about itself until it is up.
      const { connection, identity } = await connect();
      if (this.disposed) return;
      this.connectedBaseUrl = connection.baseUrl;
      this.connectedFetch = connection.fetch ?? null;
      if (!this.capabilitiesRead) {
        this.capabilities = await connection.capabilities();
        this.capabilitiesRead = true;
        if (this.disposed) return;
        this.changed();
      }
      this.agentWanted = this.agentFor(this.mode);
      this.agentProblem = null;
      const terms = this.capabilities?.terms;
      if (terms && this.acceptedTerms !== terms.version) {
        if (this.options.termsAccepted(terms)) {
          this.acceptedTerms = terms.version;
        } else {
          this.phase = "terms";
          this.terms = terms;
          this.changed();
          return;
        }
      }
      const acceptedTermsVersion = this.acceptedTerms;
      const eligibility = runnerIdentityEligibility({
        audience: connection.audience,
        identity: this.capabilities?.identity,
        issuer: identity.issuer,
      });
      if (!eligibility.use) throw new Error(eligibility.reason);
      const resolved = await resolveSession({
        resume: this.entry.resume !== "manual",
        connection,
        storedSessionId: this.entry.sessionId ?? null,
        credentials: identity.credentials(eligibility.resource),
        workspace: this.entry.workspace,
        // Only a create waits for the app set (a pod is created for it, with
        // telo versions exactly when this runner takes them); an existing
        // session is found, resumed and followed at once.
        create: async () => {
          while (!this.desiredReady()) {
            await new Promise<void>((resolve) => this.desiredWaiters.push(resolve));
            if (this.disposed) throw new SessionDisposedError();
          }
          return { apps: this.desired ?? [], ...(this.agentWanted ? { agent: this.agentWanted } : {}) };
        },
        createOptions: acceptedTermsVersion ? { acceptedTermsVersion } : {},
      });
      this.keep(resolved.session.id);
      if (this.disposed) return;
      this.session = resolved.session;
      this.workspaceSurface = sessionWorkspace(resolved.session);
      this.status = resolved.document.status;
      this.applied = resolved.document.apps.map((app) => ({
        name: app.name,
        entryRelativePath: app.entryRelativePath,
        ports: app.ports,
        ...(app.telo !== undefined ? { telo: app.telo } : {}),
      }));
      this.agentApplied = resolved.document.agent;
      this.slots.clear();
      this.originRoute = null;
      for (const app of resolved.document.apps) {
        this.slots.set(app.name, { state: app.state, ...(app.runId ? { runId: app.runId } : {}) });
      }
      this.phase = "live";
      this.subscribe();
      this.changed();
      this.advance();
    } catch (err) {
      if (this.disposed) return;
      if (err instanceof TermsRequiredError) {
        this.phase = "terms";
        this.terms = err.terms;
      } else if (err instanceof SessionTargetUnavailableError) {
        this.strand(err);
      } else {
        this.phase = "failed";
        this.problem = err instanceof TeloVersionRefusedError ? teloRefusal(err) : message(err);
      }
      this.changed();
    }
  }

  /** The app set the workspace has now; `settled` is false while a version is
   *  still being found, `versioned` whether its apps name telo versions. */
  setDesired(apps: SessionAppSpec[], settled: boolean, versioned: boolean): void {
    this.desired = apps;
    this.desiredSettled = settled;
    this.desiredVersioned = versioned;
    const waiters = this.desiredWaiters;
    this.desiredWaiters = [];
    for (const wake of waiters) wake();
    this.changed();
    this.advance();
  }

  /** Whether an agent turn is running: a set change waits for it to end. */
  setTurnActive(active: boolean): void {
    if (this.turnActive === active) return;
    this.turnActive = active;
    this.changed();
    this.advance();
  }

  /** Switch between Agent and Manual: the pod is recreated with or without
   *  the agent. */
  setMode(mode: "agent" | "manual"): void {
    this.mode = mode;
    if (!this.capabilitiesRead) return;
    this.agentWanted = this.agentFor(mode);
    this.agentProblem = null;
    this.changed();
    this.advance();
  }

  /** One app's byte channel, from the output after `fromSeq`. */
  io(app: string, fromSeq: number): SequencedRunIo {
    return this.liveSession().io(app, fromSeq);
  }

  /** The address the runner was last reached on; host-less endpoints are
   *  completed with its hostname. */
  get runnerBaseUrl(): string | null {
    return this.connectedBaseUrl;
  }

  /** The fetch the runner and its session fronts are reached through. */
  get runnerFetch(): typeof fetch | null {
    return this.connectedFetch;
  }

  /** The byte-channel mode a Run asks for: a terminal where the runner offers
   *  one, its separate streams otherwise. */
  get runIo(): IoMode {
    const offered = this.capabilities?.features.io ?? [];
    return offered.includes("tty") || offered.length === 0 ? "tty" : offered[0]!;
  }

  /** Start an app's run, once the session can: it waits for the session, the
   *  app's place in the applied set and its container. */
  run(app: string, request: RunAppRequest): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.queued.get(app)?.reject(new RunWithdrawnError());
      this.queued.set(app, { request, resolve, reject });
      this.changed();
      this.advance();
    });
  }

  /** Withdraw a Run still waiting; true when there was one. */
  withdraw(app: string): boolean {
    const waiting = this.queued.get(app);
    if (!waiting) return false;
    this.queued.delete(app);
    this.rerun.delete(app);
    waiting.reject(new RunWithdrawnError());
    this.changed();
    return true;
  }

  /** Whether a Run of the app waits here, its start not sent yet. */
  isWaiting(app: string): boolean {
    return this.queued.has(app);
  }

  /** Whether a Run was settled as this run, which was live already. */
  wasJoined(runId: string): boolean {
    return this.joined.has(runId);
  }

  /** Resolves with the id of the run asked to end, or null when the runner
   *  runs nothing there. Its ending is the Stop's, never a change's, so the
   *  run is not started again. */
  async stop(app: string): Promise<string | null> {
    this.withdraw(app);
    for (const [runId, replaced] of this.replaced) if (replaced.app === app) this.replaced.delete(runId);
    const slot = this.slots.get(app);
    if (slot?.state === "running" && slot.runId !== undefined) this.stopping.set(app, slot.runId);
    return this.liveSession().stopApp(app);
  }

  async reload(app: string): Promise<void> {
    await this.liveSession().reload(app);
  }

  /** Push the editor's files into the session after a write. Coalesced: a
   *  write during a sync is carried by one more pass. Skipped during an agent
   *  turn, when the agent owns the files — the editor only takes its writes
   *  then, and its end-of-turn reconcile converges the two. */
  sync(): void {
    if (this.turnActive || this.status?.kind !== "running" || this.disposed) return;
    this.seedFailure = null;
    if (this.seeding) {
      this.syncAgain = true;
      return;
    }
    this.seed();
  }

  /** Whether a sync is in flight. */
  get syncing(): boolean {
    return this.seeding !== null;
  }

  /** Suspend the session and let go of it: the workspace closed, or moved to
   *  Edit only. */
  async suspend(): Promise<void> {
    const session = this.session;
    // A session still starting is up on the runner too: switching it off must
    // suspend it, or it stays up after the workspace has let go of it.
    const live = this.status?.kind === "running" || this.status?.kind === "starting";
    this.dispose();
    if (!session || !live) return;
    await session.suspend();
  }

  /** Suspend the session on the runner but keep this controller, so Run
   *  resumes it and a later `suspend()` finds it already suspended: used before
   *  a sign-out revokes the credentials the suspend needs. */
  async suspendSession(): Promise<void> {
    const session = this.session;
    const live = this.status?.kind === "running" || this.status?.kind === "starting";
    if (!session || !live || this.disposed) return;
    await session.suspend();
    this.onEvent({ type: "status", status: { kind: "suspended" } });
  }

  /** Let go of the session without telling the runner anything. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.busyTimer) clearTimeout(this.busyTimer);
    this.busyTimer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.closeDebugStreams();
    for (const waiting of this.queued.values()) waiting.reject(new RunWithdrawnError());
    this.queued.clear();
    const waiters = this.desiredWaiters;
    this.desiredWaiters = [];
    for (const wake of waiters) wake();
  }

  // ---- internals -----------------------------------------------------------

  /** Remember the session this workspace holds on its control plane, or —
   *  with null — that it holds none, so the next open finds or creates one. */
  private keep(sessionId: string | null): void {
    const next: BoundSessionEntry = { ...this.entry };
    if (sessionId === null) delete next.sessionId;
    else next.sessionId = sessionId;
    this.entry = next;
    this.options.saveEntry(next);
  }

  /** Follow the session's event stream; opened again after a failed session
   *  is resumed, since a failure ends it. */
  private subscribe(): void {
    const session = this.session;
    if (!session || this.unsubscribe) return;
    this.unsubscribe = session.subscribe(
      (event) => this.onEvent(event),
      (reason) => this.onStreamClosed(reason),
    );
  }

  private agentFor(mode: "agent" | "manual"): string | null {
    return mode === "agent" && this.capabilities?.features.agents?.includes(AGENT_APP_NAME) ? AGENT_APP_NAME : null;
  }

  /** Whether the desired set may be sent: settled, and naming telo versions
   *  exactly when the runner said it takes them. */
  private desiredReady(): boolean {
    return (
      this.desired !== null &&
      this.desiredSettled &&
      this.desiredVersioned === (this.capabilities?.features.teloVersions === true)
    );
  }

  /** Hold set and agent changes after a `session_busy`, with a growing delay;
   *  a status event takes the next step sooner. */
  private holdWhileBusy(): void {
    const delay = BUSY_RETRY_MS[Math.min(this.busyAttempts, BUSY_RETRY_MS.length - 1)]!;
    this.busyAttempts++;
    this.busyTimer = setTimeout(() => {
      this.busyTimer = null;
      this.advance();
    }, delay);
  }

  private releaseBusyHold(): void {
    if (!this.busyTimer) return;
    clearTimeout(this.busyTimer);
    this.busyTimer = null;
  }

  private liveSession(): RunnerSession {
    if (!this.session) throw new Error("The workspace has no session yet.");
    return this.session;
  }

  private onEvent(event: RunEvent): void {
    if (this.disposed) return;
    if (event.type === "status" && event.status.kind === "stopped") {
      // Deleted on the control plane: nothing of it is left to resume, so the
      // next open creates a new session and seeds it.
      this.status = event.status;
      this.keep(null);
      this.phase = "failed";
      this.problem = `${this.options.controlPlane.name} deleted this workspace's session; a new one is created when you try again.`;
      this.failQueued(new Error(this.problem));
      this.options.listener.event(event);
      this.changed();
      return;
    }
    if (event.type === "status") {
      this.agentAwaitingStatus = false;
      this.releaseBusyHold();
      // The stream ends itself on a failure. That failure may be one the
      // replay of a resumed session carries, so the session is read again: one
      // that is up again is followed on, and one still failed resumes on Run.
      if (event.status.kind === "failed") {
        this.unsubscribe = null;
        void this.recheck();
      }
      const wasRunning = this.status?.kind === "running";
      this.status = event.status;
      if (event.status.kind !== "starting") this.progress = null;
      if (event.status.kind === "running" && !wasRunning) {
        this.seeded = false;
        this.debugEnded.clear();
      }
      if (event.status.kind !== "running") {
        this.originRoute = null;
        this.stopping.clear();
        for (const slot of this.slots.values()) {
          slot.state = "pending";
          delete slot.runId;
        }
      }
    } else if (event.type === "route" && event.port === undefined) {
      this.originRoute = event.state;
    } else if (event.type === "progress" && event.app === undefined) {
      if (this.status?.kind === "starting") this.progress = event.message;
    } else if (event.type === "app") {
      const slot: AppSlot =
        event.state === "running" ? { state: "running", runId: event.runId } : { state: "ready" };
      this.slots.set(event.app, slot);
      if (event.state === "ready") this.stopping.delete(event.app);
      // Ended by the change itself, whatever the process's ending looks like;
      // an exit code is the program's own and stands. Only a run the runner
      // reports ended is started again: one it kept runs on.
      const ended = event.state === "ready" ? event.ended : undefined;
      const replaced = ended ? this.replaced.get(ended.runId) : undefined;
      if (replaced && ended) {
        this.replaced.delete(ended.runId);
        if (ended.code === undefined) {
          if (replaced.rerun) this.rerun.add(event.app);
          this.options.listener.runLost(event.app, ended.runId);
          this.changed();
          this.advance();
          return;
        }
      }
      // A new slot: whatever the change ended there has been told.
      if (event.state === "ready" && !event.ended) {
        for (const [runId, entry] of this.replaced) if (entry.app === event.app) this.replaced.delete(runId);
      }
      if (event.state === "ready" && !event.ended && this.rerun.delete(event.app)) {
        this.options.listener.rerun(event.app);
      }
    }
    this.options.listener.event(event);
    this.changed();
    this.advance();
  }

  private onStreamClosed(reason: string): void {
    if (this.disposed) return;
    this.unsubscribe = null;
    this.phase = "failed";
    this.problem = reason;
    this.failQueued(new Error(reason));
    this.changed();
  }

  /** Take every step the session's state allows now. */
  private advance(): void {
    if (this.disposed || this.phase !== "live" || !this.session) return;
    const status = this.status?.kind;

    if (status === "suspended" || status === "failed") {
      if (this.queued.size > 0) void this.resume();
      return;
    }
    if (status !== "running") return;

    if (!this.seeded && !this.seeding && this.seedFailure === null) this.seed();

    // A change the runner answered `session_busy` waits out its delay, and so
    // does a Run the change would end.
    if (this.busyTimer) return;
    if (!this.applying && this.agentWanted !== this.agentApplied) {
      void this.applyAgent();
      return;
    }
    if (this.refusedSet && this.desired && !sameAppSet(this.refusedSet, this.desired)) {
      this.refusedSet = null;
      this.setProblem = null;
    }
    if (!this.applying && this.desired && this.desiredReady() && !this.refusedSet) {
      const step = appSetStep(this.applied, this.desired, this.turnActive && this.agentApplied !== null);
      if (step === "apply") {
        void this.applySet(this.desired);
        return;
      }
    }
    // A run starts on the set the workspace settled on, never on one it is about to replace.
    if (this.applying || !this.seeded || !this.desiredReady()) return;

    for (const [app, waiting] of [...this.queued]) {
      if (!this.applied.some((a) => a.name === app)) continue;
      const slot = this.slots.get(app);
      if (slot?.state === "ready") {
        this.queued.delete(app);
        void this.startRun(app, waiting);
      } else if (slot?.state === "running" && slot.runId !== this.stopping.get(app)) {
        void this.joinLiveRun(app);
      }
    }
  }

  /** A Run waits on an app whose slot runs a run no Stop ends — one live before
   *  a reload. The session's document settles it, since a replayed event may be
   *  past: still running, the Run is that run; ready, it starts; otherwise it
   *  waits on. */
  private async joinLiveRun(app: string): Promise<void> {
    const session = this.session;
    if (!session || this.checkingSlots.has(app)) return;
    this.checkingSlots.add(app);
    try {
      const document = await session.read();
      if (this.disposed || this.session !== session) return;
      const now = document.apps.find((a) => a.name === app);
      const waiting = this.queued.get(app);
      if (!waiting) return;
      if (!now) {
        this.slots.set(app, { state: "pending" });
        return;
      }
      this.slots.set(app, { state: now.state, ...(now.runId !== undefined ? { runId: now.runId } : {}) });
      if (now.state === "running" && now.runId !== undefined && now.runId !== this.stopping.get(app)) {
        this.queued.delete(app);
        this.joined.add(now.runId);
        waiting.resolve(now.runId);
      }
    } catch (err) {
      const waiting = this.queued.get(app);
      if (this.disposed || !waiting) return;
      this.queued.delete(app);
      waiting.reject(err instanceof Error ? err : new Error(message(err)));
    } finally {
      this.checkingSlots.delete(app);
      this.changed();
      this.advance();
    }
  }

  private async recheck(): Promise<void> {
    const session = this.session;
    if (!session) return;
    try {
      const document = await session.read();
      if (this.disposed || this.session !== session || document.status.kind === "failed") return;
      this.status = document.status;
      this.subscribe();
      this.changed();
      this.advance();
    } catch (err) {
      if (this.disposed) return;
      this.phase = "failed";
      this.problem = message(err);
      this.changed();
    }
  }

  /** Resume the session for a waiting Run; one resume at a time. The status
   *  that asked for it may be a replayed past one, so the session's document
   *  decides whether it is down: one already starting or running is followed. */
  private async resume(): Promise<void> {
    const session = this.session;
    if (!session || this.resuming) return;
    this.resuming = true;
    this.changed();
    try {
      const { status } = await session.read();
      if (this.disposed || this.session !== session) return;
      this.status = status.kind === "suspended" || status.kind === "failed" ? await resumeSession(session) : status;
      if (this.disposed || this.session !== session) return;
      this.subscribe();
    } catch (err) {
      if (this.disposed) return;
      if (err instanceof SessionTargetUnavailableError) this.strand(err);
      this.failQueued(err);
    } finally {
      this.resuming = false;
      this.changed();
      this.advance();
    }
  }

  private async startRun(app: string, waiting: QueuedRun): Promise<void> {
    try {
      const runId = await this.liveSession().runApp(app, waiting.request);
      waiting.resolve(runId);
    } catch (err) {
      if (err instanceof RunnerRefusal && err.code === "app_not_ready" && !this.disposed) {
        // The container is being replaced; the next `ready` starts it.
        this.slots.set(app, { state: "pending" });
        this.queued.set(app, waiting);
        this.changed();
        return;
      }
      if (err instanceof RunnerRefusal && err.code === "run_active" && !this.disposed) {
        // A run this page has not seen is live there: the document settles it.
        this.queued.set(app, waiting);
        void this.joinLiveRun(app);
        this.changed();
        return;
      }
      waiting.reject(err instanceof Error ? err : new Error(message(err)));
    }
    this.changed();
  }

  private failQueued(err: unknown): void {
    const error = err instanceof Error ? err : new Error(message(err));
    for (const waiting of this.queued.values()) waiting.reject(error);
    this.queued.clear();
  }

  private runningApps(names: (name: string) => boolean): void {
    for (const [app, slot] of this.slots) {
      if (slot.state === "running" && slot.runId !== undefined) this.replaced.set(slot.runId, { app, rerun: names(app) });
    }
  }

  private async applySet(apps: SessionAppSpec[]): Promise<void> {
    const session = this.liveSession();
    this.applying = true;
    this.setProblem = null;
    this.changed();
    this.runningApps((name) => apps.some((a) => a.name === name));
    try {
      await session.setApps(apps);
      this.busyAttempts = 0;
      const before = new Set(this.applied.map((a) => a.name));
      this.applied = apps;
      for (const app of apps) if (!before.has(app.name)) this.slots.set(app.name, { state: "pending" });
      for (const name of [...this.slots.keys()]) if (!apps.some((a) => a.name === name)) this.slots.delete(name);
    } catch (err) {
      this.rerun.clear();
      this.replaced.clear();
      if (isSessionBusy(err)) {
        this.holdWhileBusy();
      } else {
        this.setProblem = err instanceof TeloVersionRefusedError ? teloRefusal(err) : message(err);
        // Not retried until the set changes again: the same set would be refused
        // the same way.
        this.refusedSet = apps;
      }
    } finally {
      this.applying = false;
      this.changed();
      this.advance();
    }
  }

  private async applyAgent(): Promise<void> {
    const session = this.liveSession();
    const wanted = this.agentWanted;
    this.applying = true;
    this.changed();
    this.runningApps(() => true);
    try {
      await session.setAgent(wanted);
      this.busyAttempts = 0;
      this.agentApplied = wanted;
      this.agentAwaitingStatus = true;
    } catch (err) {
      this.rerun.clear();
      this.replaced.clear();
      if (isSessionBusy(err)) {
        this.holdWhileBusy();
      } else {
        this.agentWanted = this.agentApplied;
        this.agentProblem = `The session's agent could not be changed: ${message(err)}`;
        this.options.listener.syncFailed(this.agentProblem);
      }
    } finally {
      this.applying = false;
      this.changed();
      this.advance();
    }
  }

  /** Whether the runner reports the session running now; what it reports replaces a replayed status. */
  private async runningNow(): Promise<boolean> {
    const session = this.session;
    if (!session) return false;
    const document = await session.read();
    if (document.status.kind === "running") return true;
    this.status = document.status;
    return false;
  }

  private seed(): void {
    const surface = this.workspaceSurface;
    // The workspace route answers only a running session: nothing is read or
    // sent to one that is suspended, starting, failed or let go of.
    if (!surface || this.disposed || this.status?.kind !== "running") return;
    this.syncAgain = false;
    // The event stream replays history after a resume, so a `running` status
    // may be a past one: the session's own word is asked before it is read.
    this.seeding = this.runningNow()
      .then(async (running) => {
        if (!running) return;
        await seedDelta(surface, this.options.bridge);
        this.seeded = true;
      })
      .catch((err: unknown) => {
        if (err instanceof SessionGoneError) {
          this.phase = "failed";
          this.problem = `${this.options.controlPlane.name} no longer holds this workspace's session.`;
          return;
        }
        // The session went down under the sync; its next `running` syncs it.
        if (err instanceof RunnerRefusal && err.code === "not_running" && this.status?.kind !== "running") return;
        // Not retried here: a failed push would retry from `advance` at once,
        // forever. The next write, or a retry from the header, tries again. A
        // Run waiting on it cannot start on files the session does not have, so
        // it ends with the same reason.
        const text = `The workspace could not be synced to its session: ${message(err)}`;
        this.seedFailure = text;
        this.failQueued(new Error(text));
      })
      .finally(() => {
        this.seeding = null;
        if (this.syncAgain && !this.disposed) this.seed();
        this.changed();
        this.advance();
      });
    this.changed();
  }

  private compose(): WorkspaceSessionState {
    const status = this.status;
    const pending: WorkspaceSessionState["appSet"]["pending"] = this.applying
      ? "applying"
      : this.desired && !sameAppSet(this.applied, this.desired) && !this.refusedSet
        ? this.turnActive && this.agentApplied !== null
          ? "turn"
          : status?.kind === "running"
            ? "applying"
            : "session"
        : "none";
    const waiting = new Map<string, RunWait>();
    for (const app of this.queued.keys()) {
      waiting.set(
        app,
        status?.kind !== "running" || !this.seeded
          ? "session"
          : !this.desiredReady() || !this.applied.some((a) => a.name === app)
            ? pending === "turn"
              ? "turn"
              : "app-set"
            : "app",
      );
    }
    return {
      capabilities: this.capabilities,
      agentOffered: this.capabilitiesRead ? this.capabilities?.features.agents?.includes(AGENT_APP_NAME) === true : null,
      phase: this.phase,
      controlPlaneKey: this.options.controlPlane.key,
      problem: this.problem,
      terms: this.terms,
      sessionId: this.session?.id ?? null,
      status,
      progress: this.progress,
      syncProblem: this.seedFailure,
      applied: new Set(this.applied.map((a) => a.name)),
      appSet: { pending, problem: this.setProblem },
      slots: new Map([...this.slots].map(([name, slot]) => [name, { ...slot }])),
      waiting,
      agent: status?.kind === "running" ? (status.agent ?? null) : null,
      agentUnavailable: this.agentUnavailable(),
      agentView: this.agentViewNow(),
      inspectUrl: status?.kind === "running" ? (status.inspectUrl ?? null) : null,
      endpoints: status?.kind === "running" ? (status.endpoints ?? []) : [],
      targetUnavailable: this.stranded !== null,
    };
  }

  private agentUnavailable(): string | null {
    return this.mode === "agent" && this.status?.kind === "running" ? this.agentProblem : null;
  }

  private agentViewNow(): AgentView | null {
    const status = this.status;
    if (this.mode !== "agent" || status?.kind !== "running" || this.agentProblem) return null;
    if (this.applying || this.agentAwaitingStatus || this.agentApplied === null) return null;
    if (this.agentWanted !== this.agentApplied) return null;
    return agentView(status.agentStatus, status.agent !== undefined);
  }

  /** Starts the session's agent fresh, under the name it runs by now. */
  async retryAgent(): Promise<void> {
    const name = this.agentApplied;
    if (name === null || this.applying) return;
    const session = this.liveSession();
    this.agentProblem = null;
    this.applying = true;
    this.changed();
    try {
      await session.setAgent(name);
      this.agentAwaitingStatus = true;
    } catch (err) {
      this.agentProblem = `The session's agent could not be restarted: ${message(err)}`;
      this.options.listener.syncFailed(this.agentProblem);
    } finally {
      this.applying = false;
      this.changed();
      this.advance();
    }
  }

  private changed(): void {
    if (this.disposed) return;
    this.followDebugStreams();
    this.snapshot = this.compose();
    this.options.listener.changed();
  }

  private strand(err: SessionTargetUnavailableError): void {
    this.phase = "failed";
    this.problem = err.message;
    this.stranded = err.session;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** One debug stream per applied app while the running session's front
   *  serves them (`sessionFeatures` names `debug`) and its origin is routed (no
   *  `route` told, or the last one `programmed`); a runner that is its own
   *  front sends them on its event stream instead. An app's stream is opened
   *  once its slot has left `pending` (the front knows it from then on). One
   *  the front does not serve now is opened again at the next event; one that
   *  ends otherwise is reported. */
  private followDebugStreams(): void {
    const status = this.status;
    const session = this.session;
    const served =
      this.phase === "live" &&
      session !== null &&
      status?.kind === "running" &&
      status.sessionUrl !== undefined &&
      (status.sessionFeatures ?? []).includes("debug") &&
      (this.originRoute === null || this.originRoute === "programmed");
    // The front serves an app's stream once it has told the app's slot (`ready`).
    const wanted = new Set(
      served ? this.applied.filter((a) => (this.slots.get(a.name)?.state ?? "pending") !== "pending").map((a) => a.name) : [],
    );
    for (const [app, stream] of [...this.debugStreams]) {
      if (wanted.has(app)) continue;
      stream.close();
      this.debugStreams.delete(app);
    }
    if (!served || !session) return;
    for (const app of wanted) {
      if (this.debugStreams.has(app) || this.debugEnded.has(app)) continue;
      const stream = { close: () => undefined as void };
      this.debugStreams.set(app, stream);
      stream.close = session.debug(
        app,
        (frame) => {
          if (this.disposed || this.session !== session) return;
          this.options.listener.event({ type: "debug", app, frame });
        },
        (reason, notServed) => {
          if (this.debugStreams.get(app) !== stream) return;
          this.debugStreams.delete(app);
          // The front or its route does not serve the app now: opened again at the next event.
          if (notServed) return;
          this.debugEnded.add(app);
          if (!this.disposed && this.session === session) {
            this.options.listener.syncFailed(`The debug stream of '${app}' ended: ${reason}`);
          }
        },
      );
    }
  }

  private closeDebugStreams(): void {
    for (const stream of this.debugStreams.values()) stream.close();
    this.debugStreams.clear();
  }
}
