import type { DebugFrame } from "@telorun/debug-wire";
import type { WorkspaceBridge } from "../../agent/types";
import type { RunnerCredentials } from "../runner-credentials";
import type { SessionControlPlane } from "../session-control-plane";
import type { WorkspaceIdentity } from "../workspace-session";
import {
  RunnerRefusal,
  SessionGoneError,
  type CreateSessionRequest,
  type CreatedSession,
  type RunAppRequest,
  type RunEvent,
  type RunnerCapabilities,
  type RunnerConnection,
  type RunnerSession,
  type RunStatus,
  type SequencedRunIo,
  type SessionAppSpec,
  type SessionDocument,
} from "../types";

/** One session the fake runner holds, driven by the test. */
export class FakeSession implements RunnerSession {
  status: RunStatus = { kind: "starting" };
  agent: string | null;
  readonly setAppsCalls: SessionAppSpec[][] = [];
  readonly runCalls: Array<{ app: string; request: RunAppRequest }> = [];
  readonly stopCalls: string[] = [];
  private readonly listeners = new Set<(event: RunEvent) => void>();
  /** Every event told, which a new stream replays from its cursor. */
  private readonly history: RunEvent[] = [];
  private readonly states = new Map<string, { state: "pending" | "ready" | "running"; runId?: string }>();
  private runs = 0;

  constructor(
    readonly id: string,
    public apps: SessionAppSpec[],
    agent: string | null,
  ) {
    this.agent = agent;
    for (const app of apps) this.states.set(app.name, { state: "pending" });
  }

  emit(event: RunEvent): void {
    if (event.type === "status") this.status = event.status;
    if (event.type === "app") {
      this.states.set(event.app, event.state === "running" ? { state: "running", runId: event.runId } : { state: "ready" });
    }
    this.history.push(event);
    for (const listener of [...this.listeners]) listener(event);
  }

  /** The workload is up: every app ready. */
  up(): void {
    this.emit({ type: "status", status: { kind: "running" } });
    for (const app of this.apps) this.emit({ type: "app", app: app.name, state: "ready" });
  }

  async read(): Promise<SessionDocument> {
    return {
      sessionId: this.id,
      workspace: "ws",
      status: this.status,
      agent: this.agent,
      config: {},
      createdAt: "2026-01-01T00:00:00Z",
      lastActiveAt: "2026-01-01T00:00:00Z",
      suspendedAt: null,
      apps: this.apps.map((a) => ({
        name: a.name,
        entryRelativePath: a.entryRelativePath,
        ports: a.ports ?? [],
        ...(a.telo ? { telo: a.telo } : {}),
        state: this.states.get(a.name)?.state ?? "pending",
        ...(this.states.get(a.name)?.runId ? { runId: this.states.get(a.name)!.runId } : {}),
        generation: 0,
      })),
    };
  }
  /** Set to refuse the next resumes as the runner would. */
  resumeRefusal: Error | null = null;
  deleted = false;
  /** Each app's open debug stream: call it to deliver a frame. */
  readonly debugStreams = new Map<string, (frame: DebugFrame) => void>();

  /** How many resumes reached the runner. */
  resumes = 0;
  /** Set to have another client's resume land just before the next one,
   *  leaving the session starting or already running. */
  resumedElsewhere: "starting" | "running" | null = null;

  async resume() {
    this.resumes++;
    if (this.resumeRefusal) throw this.resumeRefusal;
    const elsewhere = this.resumedElsewhere;
    this.resumedElsewhere = null;
    if (elsewhere) this.emit({ type: "status", status: { kind: "starting" } });
    if (elsewhere === "running") this.up();
    if (this.status.kind !== "suspended" && this.status.kind !== "failed") {
      throw new RunnerRefusal(409, "not_suspended", `The session is ${this.status.kind}.`);
    }
    this.emit({ type: "status", status: { kind: "starting" } });
  }
  async delete() {
    this.deleted = true;
  }
  readonly debugClosers = new Map<string, (reason: string, notServed?: boolean) => void>();
  debug(app: string, onFrame: (frame: DebugFrame) => void, onClosed: (reason: string, notServed?: boolean) => void): () => void {
    this.debugStreams.set(app, onFrame);
    this.debugClosers.set(app, onClosed);
    return () => {
      if (this.debugStreams.get(app) === onFrame) this.debugStreams.delete(app);
    };
  }
  async suspend() {
    this.emit({ type: "status", status: { kind: "suspended" } });
  }
  async setApps(apps: SessionAppSpec[]) {
    this.setAppsCalls.push(apps);
    for (const [name, slot] of this.states) {
      if (slot.state === "running") {
        this.emit({ type: "app", app: name, state: "ready", ended: { runId: slot.runId!, reason: "the app set changed" } });
      }
    }
    this.apps = apps;
  }
  async setAgent(name: string | null) {
    this.agent = name;
  }
  async runApp(app: string, request: RunAppRequest): Promise<string> {
    this.runCalls.push({ app, request });
    if (this.states.get(app)?.state !== "ready") throw new RunnerRefusal(409, "app_not_ready", `app '${app}' is not ready yet`);
    const runId = `run-${++this.runs}`;
    this.emit({ type: "app", app, state: "running", runId });
    return runId;
  }
  async stopApp(app: string): Promise<string | null> {
    this.stopCalls.push(app);
    const slot = this.states.get(app);
    if (slot?.state !== "running") return null;
    this.emit({ type: "app", app, state: "ready", ended: { runId: slot.runId!, signal: "SIGTERM" } });
    return slot.runId!;
  }

  /** Forget a live run without an event, as a run this page was never told the
   *  ending of. */
  dropRun(app: string): void {
    this.states.set(app, { state: "ready" });
  }
  async reload() {}
  async workspaceTree() {
    return [];
  }
  async readWorkspaceFile() {
    return "";
  }
  async applyWorkspace() {}
  /** Every event told from now on. */
  subscribe(onEvent: (event: RunEvent) => void) {
    return this.stream(onEvent, { value: this.history.length });
  }

  /** As a client's event stream: what was told after `cursor` is replayed once
   *  the stream opens, then every event as it is told. */
  stream(onEvent: (event: RunEvent) => void, cursor: { value: number }) {
    let open = true;
    const deliver = (event: RunEvent) => {
      cursor.value++;
      onEvent(event);
    };
    const replay = this.history.slice(cursor.value);
    const live = (event: RunEvent) => {
      if (pending === null) deliver(event);
      else pending.push(event);
    };
    let pending: RunEvent[] | null = [];
    this.listeners.add(live);
    void Promise.resolve().then(() => {
      if (!open) return;
      for (const event of replay) deliver(event);
      const told = pending ?? [];
      pending = null;
      for (const event of told) deliver(event);
    });
    return () => {
      open = false;
      this.listeners.delete(live);
    };
  }
  /** Each byte channel opened: its app and the output it starts after. */
  readonly ioOpens: Array<{ app: string; fromSeq: number }> = [];
  io(app: string, fromSeq: number): SequencedRunIo {
    return {
      lastSeq: () => 0,
      open: () => {
        this.ioOpens.push({ app, fromSeq });
        return { send() {}, resize() {}, close() {} };
      },
    };
  }
}

/** An account's sign-in: its credentials send `Authorization: DPoP <account>`. */
export function fakeIdentity(account: string, issuer: string): WorkspaceIdentity {
  return {
    issuer,
    credentials: () => ({ headers: async () => ({ authorization: `DPoP ${account}`, dpop: "proof" }) }),
  };
}

/** A control plane's runner protocol holding sessions in memory, answering as
 *  the `/v1` contract does: every session is the account's that created it,
 *  and is reached only by that account. */
export class FakeRunner {
  readonly creates: CreateSessionRequest[] = [];
  readonly sessions = new Map<string, FakeSession>();
  /** Each session's account. */
  readonly owners = new Map<string, string>();
  private minted = 0;
  capabilities: RunnerCapabilities;


  readonly connection: RunnerConnection;

  constructor(
    readonly address = "https://cp.test",
    private readonly prefix = "s",
  ) {
    this.capabilities = {
      displayName: "Fake",
      description: "",
      config: { schema: {} },
      features: { io: ["tty", "streams"], ports: true, agents: ["authoring-agent"] },
      identity: {
        resource: address,
        authorization_servers: [address],
        dpop_bound_access_tokens_required: true,
        dpop_signing_alg_values_supported: ["ES256"],
      },
    };
    this.connection = this.connect();
  }

  private connect(): RunnerConnection {
    return {
    baseUrl: `${this.address}/runner`,
    audience: this.address,
    capabilities: async () => this.capabilities,
    createSession: async (request, options): Promise<CreatedSession> => {
      this.creates.push(request);
      const id = `${this.prefix}${++this.minted}`;
      this.sessions.set(id, new FakeSession(id, request.apps, request.agent ?? null));
      this.owners.set(id, await this.callerOf(options.credentials));
      return { kind: "created", sessionId: id };
    },
    listSessions: async (workspace, credentials) => {
      const caller = await this.callerOf(credentials);
      return [...this.sessions.keys()]
        .filter((id) => this.owners.get(id) === caller)
        .map((id) => ({ sessionId: id, workspace, status: this.sessions.get(id)!.status.kind, lastActiveAt: "" }));
    },
    session: (sessionId, credentials) => {
      const held = this.sessions.get(sessionId);
      const runner = this;
      // One stream cursor per client, as the http client keeps it.
      const cursor = { value: 0 };
      // Every route asks the credentials, as the http client does, and a
      // session another account holds answers like one that does not exist.
      const guard = async <T>(work: (session: FakeSession) => Promise<T>): Promise<T> => {
        if (!held || (await runner.callerOf(credentials)) !== runner.owners.get(sessionId)) throw new SessionGoneError();
        return work(held);
      };
      return {
        id: sessionId,
        read: () => guard((s) => s.read()),
        resume: () => guard((s) => s.resume()),
        suspend: () => guard((s) => s.suspend()),
        setApps: (apps) => guard((s) => s.setApps(apps)),
        setAgent: (name) => guard((s) => s.setAgent(name)),
        runApp: (app, request) => guard((s) => s.runApp(app, request)),
        stopApp: (app) => guard((s) => s.stopApp(app)),
        reload: () => guard((s) => s.reload()),
        workspaceTree: () => guard((s) => s.workspaceTree()),
        readWorkspaceFile: () => guard((s) => s.readWorkspaceFile()),
        applyWorkspace: () => guard((s) => s.applyWorkspace()),
        subscribe: (onEvent) => (held ? held.stream(onEvent, cursor) : () => undefined),
        io: (app, fromSeq) => held!.io(app, fromSeq),
        delete: () =>
          guard(async (s) => {
            await s.delete();
            runner.sessions.delete(sessionId);
          }),
        debug: (app, onFrame, onClosed) => (held ? held.debug(app, onFrame, onClosed) : () => undefined),
      };
    },
    };
  }

  /** How many times a session reached this control plane. */
  connects = 0;

  /** This control plane as a workspace's session reaches it, signed in as
   *  `account`; with null, signed out. */
  controlPlane(account: string | null = "ada", name = "Acme"): SessionControlPlane {
    return {
      key: this.address,
      name,
      connect:
        account === null
          ? null
          : async () => {
              this.connects++;
              return { connection: this.connection, identity: fakeIdentity(account, this.address) };
            },
    };
  }

  /** Which account a request with these credentials is. */
  async callerOf(credentials: RunnerCredentials): Promise<string> {
    const { authorization = "" } = await credentials.headers({ method: "GET", url: `${this.address}/runner/v1/sessions` });
    return authorization.replace(/^DPoP /, "");
  }

  /** Forget a session, as retention does. */
  drop(sessionId: string): void {
    this.sessions.delete(sessionId);
  }
}

/** A bridge over an empty editor workspace: seeding it writes nothing. */
export const emptyBridge: WorkspaceBridge = {
  snapshot: async () => new Map(),
  readFile: async () => "",
  readBytes: async () => new Uint8Array(),
  probeFile: async () => ({ kind: "missing" as const }),
  applyChanges: async () => undefined,
  editorFile: () => null,
  workspaceFile: () => null,
};

export function app(name: string, ports: number[] = []): SessionAppSpec {
  return { name, entryRelativePath: `${name}/telo.yaml`, ports: ports.map((port) => ({ port, env: "PORT", protocol: "http", transport: "tcp", exposure: "network" })) };
}

/** Let queued promise work settle. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}
