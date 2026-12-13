import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { toast } from "sonner";

import { type DebugFrame, isEventFrame } from "@telorun/debug-wire";

import type { SessionAgentState, WorkspaceBridge } from "../agent/types";
import { openExternal } from "../external-link";
import { clearedRuns, rememberClearedRuns } from "./cleared-runs";
import { rememberStoppedRun, stoppedRuns } from "./stopped-runs";
import { isAlwaysOpen, setAlwaysOpen } from "./open-app-preference";
import { isOwnPage, openAddressFor, parseWebUrl, type OpenUrlEvent, type OpenUrlRequest } from "./open-url-request";
import { openWithoutGesture } from "./open-url-launch";
import type { DesiredAppSet } from "./session-apps";
import { TerminalBuffer } from "./terminal-buffer";
import {
  RunnerRefusal,
  SessionGoneError,
  type AvailabilityAction,
  type RunAppRequest,
  type RunEvent,
  type RunnerEndpoint,
  type RunnerTerms,
  type RunOutcomeEvent,
  type RunPhase,
  type RunReachabilityState,
  type RunRouteState,
  type SequencedRunIo,
} from "./types";
import type { SessionControlPlane } from "./session-control-plane";
import type { BoundSessionEntry } from "./workspace-session-entry";
import {
  RunWithdrawnError,
  WorkspaceSession,
  type WorkspaceSessionState,
} from "./workspace-session";

/** Per-application run history cap. Oldest runs beyond this are evicted and
 *  their terminal torn down. */
const MAX_RUNS_PER_APP = 10;
/** Ring cap on buffered debug frames (events + log lines) held per run. */
const MAX_DEBUG_FRAMES = 5_000;
/** How long a run's terminal keeps listening after the run ended: its last
 *  output and its ending travel on two channels. */
const RUN_OUTPUT_GRACE_MS = 1_000;
/** How long a run this page did not start waits before its terminal opens. */
const ADOPTED_TERMINAL_DELAY_MS = 300;

/** How one run of one app stands. `queued` is a Run waiting on the session —
 *  the session itself, the app set, or the app's container — and says which
 *  through the session's state. */
export type AppRunStatus =
  | { kind: "queued" }
  | { kind: "starting" }
  | { kind: "running" }
  | { kind: "exited"; code: number }
  | { kind: "signalled"; signal: string }
  | { kind: "failed"; message: string }
  | { kind: "stopped" }
  /** Over without this page seeing how: the session under it went away. */
  | { kind: "ended"; reason: string };

const SESSION_RESTARTED = "the session was restarted";

export function isRunLive(status: AppRunStatus): boolean {
  return status.kind === "queued" || status.kind === "starting" || status.kind === "running";
}

/** One run of one Application — a Run pressed, or a run the session reports
 *  that this page did not start (re-attached after a reload). Newest-first
 *  within its app's list. Live objects (the terminal) live in a ref-held side
 *  table keyed by `id`, so high-frequency byte output never churns React state. */
/** Newest notices kept per run record. */
const MAX_NOTICES_PER_RUN = 16;
/** Handled addresses remembered per run record; the oldest are forgotten first. */
const MAX_HANDLED_PER_RUN = 64;

function trimHandled(handled: Set<string>, recordId: string): void {
  const prefix = `${recordId}|`;
  const own = [...handled].filter((id) => id.startsWith(prefix));
  for (const id of own.slice(0, Math.max(0, own.length - MAX_HANDLED_PER_RUN))) handled.delete(id);
}

export interface RunRecord {
  id: string;
  /** The runner's id for the run, once it started. */
  runId?: string;
  /** Application module `filePath` this run belongs to. */
  appPath: string;
  /** The app's name in the session. */
  app: string;
  /** The control plane that runs it, by its name. */
  controlPlaneName: string;
  status: AppRunStatus;
  /** When this page started the run; null for one it did not see start (adopted
   *  after a reload, or rebuilt from the session's replay), whose time is not known. */
  startedAt: number | null;
  /** True once the run streams a terminal — read via `getTerminal(id)`. */
  hasTerminal: boolean;
  /** Latest coming-up progress of the app while its run starts. */
  progress: { phase: RunPhase; message: string } | null;
  /** Frames from the workload's kernel debug stream (events), fed to the Debug
   *  panel's Events tab. Newest appended; capped. */
  debugFrames: DebugFrame[];
  /** Total frames ever appended (incl. evicted ones). */
  debugFrameSeq: number;
  /** Per-port reachability of the app's declared ports, while it runs. */
  portReachability: Map<number, RunReachabilityState>;
  /** Whether the runner's cluster programmed each published host, keyed by port. */
  portRoutes: Map<number, { state: RunRouteState; host: string; app?: string; reason?: string }>;
  /** Latest generation outcome of the app, keyed by app name. */
  runs: Record<string, RunOutcomeEvent>;
  /** When each app's latest `runs` event arrived here, by app name. */
  outcomeAt: Record<string, number>;
  /** The telo version the app's set entry named; absent when the runner does
   *  not choose one per application. */
  requestedTelo?: string;
  /** The version the app's runtime last reported for itself, by app name. */
  reportedTelo: Record<string, string>;
  /** Declared ports the runner could not route, by port, with its reason. */
  unroutablePorts: Map<number, string>;
  /** The endpoints the session publishes for this app's ports. */
  endpoints: RunnerEndpoint[];
  /** Set once Stop was pressed: the run's ending is then read as stopped. */
  stopRequested?: boolean;
  /** A run this page did not start: live before a reload, or asked for by
   *  another client. Its open requests are shown, never asked about. */
  adopted?: boolean;
}

/** The co-resident agent of the workspace's session, while it is running. */
export interface CoResidentAgentSession {
  sessionId: string;
  baseUrl: string;
  token?: string;
}

/** Unavailable/setup-required banner shown in the run dock when a run failed to
 *  start because of environment or config. Not a run — no record, no events. */
export interface UnavailableRun {
  /** What could not run it: the control plane's name. */
  title: string;
  message: string;
  remediation?: string;
  action?: AvailabilityAction;
  recheck?: () => Promise<void>;
}

/** One required variable/secret an Application declares with no default and no
 *  value in the workspace's env files — a run cannot start until it is filled. */
export interface MissingConfigEntry {
  name: string;
  envVar: string;
  secret: boolean;
}

/** An env file — or the workspace marker bounding them — that keeps the
 *  workspace's env files from being the run's environment. */
export interface EnvFileProblem {
  /** Relative to the workspace root. */
  file: string;
  reason: string;
}

/** Why a run never started. Held per Application and rendered in that app's run
 *  dock — the same surface the run's own output would have used. */
export type RunBlocker =
  | ({ kind: "unavailable" } & UnavailableRun)
  | { kind: "missing-config"; entries: MissingConfigEntry[] }
  | { kind: "env-files"; problems: EnvFileProblem[] }
  | { kind: "outside-workspace"; importer: string; source: string; target: string };

/** Per-Application dock geometry, held in memory. */
export interface RunDockState {
  open: boolean;
  height: number;
  maximized: boolean;
}

export const RUN_DOCK_MIN_HEIGHT = 160;
const DEFAULT_DOCK: RunDockState = { open: false, height: 340, maximized: false };

/**
 * What the editor binds the run context to: one open workspace in Agent or
 * Manual mode, on its control plane. A binding naming another workspace,
 * control plane or sign-in than the session held suspends that session.
 */
export interface WorkspaceBinding {
  workspaceKey: string;
  entry: BoundSessionEntry;
  mode: "agent" | "manual";
  /** A new object rebinds: another control plane, or another sign-in there. */
  controlPlane: SessionControlPlane;
  termsAccepted(terms: RunnerTerms): boolean;
  saveEntry(entry: BoundSessionEntry): void;
  bridge: WorkspaceBridge;
  /** A fresh Run request for an app the session asks to start again, or null
   *  when it cannot run now (the reason shown as its dock's blocker). */
  prepareRun(appPath: string): Promise<RunAppRequest | null>;
}

/** What a Run waits for before anything is started: its app joining the
 *  session's app set (its telo version, or the engine's first analysis of the
 *  workspace's applications), or the engine's first analysis of the app. */
export type PreRunWait = "app-set" | "analysis";

/** A Run waiting before it starts: `signal` aborts when it is cancelled, its
 *  application goes away or the workspace is released. */
export interface PendingRun {
  signal: AbortSignal;
  /** The wait is over, however it ended. */
  end(): void;
}

interface RunContextValue {
  /** Bind the open workspace's session. Null lets go of it without telling
   *  the runner — what to bind is not known now (the editor remounted, a
   *  workspace or a sign-in is still being found) — and binding the same
   *  workspace on the same control plane again carries on with it. */
  bindWorkspace(binding: WorkspaceBinding | null): void;
  /** Suspend the workspace's session and let go of it: the workspace closed or
   *  moved to Edit only. Resolves once the runner answered; a failure is shown. */
  closeSession(): Promise<void>;
  /** Suspend the bound session when it is on the control plane `key` and unbind it,
   *  resolving once the control plane has answered; a failure is shown, not thrown. */
  suspendSessionOn(key: string): Promise<void>;
  /** The workspace session, or null where there is none. */
  session: WorkspaceSessionState | null;
  /** The runner's terms were accepted: carry on opening the session. */
  acceptSessionTerms(version: string): void;
  /** Try to open the session again after it could not be had. */
  retrySession(): void;
  /** Delete the session its target no longer takes and create the
   *  workspace's session anew (`targetUnavailable`). */
  startSessionAnew(): Promise<void>;
  /** The workspace's app set, as the editor computes it. */
  setDesiredApps(set: DesiredAppSet): void;
  /** Whether an agent turn runs: an app-set change waits for it. */
  setTurnActive(active: boolean): void;
  /** Push the editor's files into the session after a save. */
  syncWorkspace(): void;
  /** Whether a sync into the session is in flight. */
  syncing(): boolean;
  /** The session's agent, as the agent panel consumes it. */
  sessionAgent: SessionAgentState;
  /** The app's name in the session, or null when it is not in the set. */
  appNameOf(appPath: string): string | null;
  /** The io a Run asks for on this control plane. */
  runIo(): RunAppRequest["io"];

  /** Run an Application with the request the editor prepared. */
  runApp(appPath: string, request: RunAppRequest): Promise<void>;
  stopRun(recordId: string): Promise<void>;
  reloadRun(recordId: string): Promise<void>;
  removeRun(recordId: string): void;
  clearRunsForApp(appPath: string): void;
  selectRun(recordId: string): void;
  runsForApp(appPath: string): RunRecord[];
  liveRunForApp(appPath: string): RunRecord | null;
  latestRunForApp(appPath: string): RunRecord | null;
  selectedRunForApp(appPath: string): RunRecord | null;
  isStartingApp(appPath: string): boolean;
  /** What a Run of the app waits for before it starts, or null. */
  runWaitFor(appPath: string): PreRunWait | null;
  /** Start a Run's wait, opening its dock; null when a Run already waits, so
   *  a second press queues no second start. */
  beginRunWait(appPath: string, waitsFor: PreRunWait): PendingRun | null;
  /** End the app's wait without starting anything. */
  cancelRunWait(appPath: string): void;
  /** Resolves true once the app is in the app set, false when a settled set
   *  leaves it out, null when `signal` aborts first. */
  untilInAppSet(appPath: string, signal: AbortSignal): Promise<boolean | null>;

  blockerForApp(appPath: string): RunBlocker | null;
  showBlocker(appPath: string, blocker: RunBlocker): void;
  clearBlocker(appPath: string): void;

  dockForApp(appPath: string): RunDockState;
  dockHasContent(appPath: string): boolean;
  /** Whether the dock COVERS the module pane right now: maximized, open, and
   *  holding something — the one authority the dock, the view area and the
   *  bar's restore toggle all render against. */
  dockFillsPane(appPath: string): boolean;
  setDockOpen(appPath: string, open: boolean): void;
  setDockHeight(appPath: string, height: number): void;
  setDockMaximized(appPath: string, maximized: boolean): void;

  /** Forget everything held for an Application — its runs, its dock, its
   *  blocker and its selection — stopping a live run of it. */
  forgetApp(appPath: string): void;

  getTerminal(recordId: string): TerminalBuffer | null;
  /** The address the session's runner was last reached on. */
  runnerBaseUrl(): string | null;

  /** Open requests of live runs: a `confirm` one is asked in a dialog, a
   *  `notice` one is shown in the run dock. */
  openUrlRequests: OpenUrlRequest[];
  /** Settle a request: open its address (remembering "always" for a `port`
   *  one when asked), or leave it, which records nothing. */
  answerOpenUrl(id: string, answer: { open: boolean; always?: boolean }): void;
}

const RunContextValue = createContext<RunContextValue | null>(null);

export function useRun(): RunContextValue {
  const ctx = useContext(RunContextValue);
  if (!ctx) throw new Error("useRun() called outside <RunProvider>");
  return ctx;
}

function newRecord(fields: {
  appPath: string;
  app: string;
  controlPlaneName: string;
  status: AppRunStatus;
  requestedTelo?: string;
  startedAt: number | null;
}): RunRecord {
  return {
    id: crypto.randomUUID(),
    appPath: fields.appPath,
    app: fields.app,
    controlPlaneName: fields.controlPlaneName,
    status: fields.status,
    startedAt: fields.startedAt,
    hasTerminal: false,
    progress: null,
    debugFrames: [],
    debugFrameSeq: 0,
    portReachability: new Map(),
    portRoutes: new Map(),
    runs: {},
    outcomeAt: {},
    ...(fields.requestedTelo !== undefined ? { requestedTelo: fields.requestedTelo } : {}),
    reportedTelo: {},
    unroutablePorts: new Map(),
    endpoints: [],
  };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function RunProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<WorkspaceSessionState | null>(null);
  const controllerRef = useRef<WorkspaceSession | null>(null);
  const bindingRef = useRef<WorkspaceBinding | null>(null);
  // App name ↔ module path, from the editor's app set — in state for readers,
  // and in a ref for the event handlers, which outlive a render.
  const [apps, setApps] = useState<AppIndex>(EMPTY_APPS);
  const appsRef = useRef(apps);
  appsRef.current = apps;

  const [runsByApp, setRunsByApp] = useState<Map<string, RunRecord[]>>(new Map());
  const runsRef = useRef(runsByApp);
  runsRef.current = runsByApp;
  const [selectedRunIdByApp, setSelectedRunIdByApp] = useState<Map<string, string>>(new Map());
  const [blockerByApp, setBlockerByApp] = useState<Map<string, RunBlocker>>(new Map());
  const [dockByApp, setDockByApp] = useState<Map<string, RunDockState>>(new Map());
  const [openUrlRequests, setOpenUrlRequests] = useState<OpenUrlRequest[]>([]);
  const openUrlRequestsRef = useRef(openUrlRequests);
  openUrlRequestsRef.current = openUrlRequests;
  // Open requests waiting for their run's endpoint, and the (run, address)
  // pairs already handled, so a duplicate or a replay asks nothing twice.
  const waitingOpenRef = useRef<Array<{ recordId: string; event: OpenUrlEvent }>>([]);
  const handledOpenRef = useRef<Set<string>>(new Set());
  const [terminals, setTerminals] = useState<Map<string, TerminalBuffer>>(new Map());
  // Each run's byte channel, so the next run of the app starts after it.
  const ios = useRef<Map<string, SequencedRunIo>>(new Map());
  const terminalTable = useRef<Map<string, TerminalBuffer>>(new Map());

  const setTerminal = useCallback((recordId: string, terminal: TerminalBuffer | null) => {
    setTerminals((prev) => {
      if (terminal === null && !prev.has(recordId)) return prev;
      const next = new Map(prev);
      if (terminal === null) next.delete(recordId);
      else next.set(recordId, terminal);
      return next;
    });
  }, []);

  const disposeTerminal = useCallback(
    (recordId: string) => {
      terminalTable.current.get(recordId)?.dispose();
      terminalTable.current.delete(recordId);
      ios.current.delete(recordId);
      setTerminal(recordId, null);
    },
    [setTerminal],
  );

  // Each change is applied to the ref at once as well, so the event handlers
  // that follow it in the same tick see it; the render that commits it
  // assigns the same value.
  const updateRecord = useCallback((recordId: string, mut: (record: RunRecord) => RunRecord) => {
    const apply = (prev: Map<string, RunRecord[]>) => {
      for (const [appPath, records] of prev) {
        const idx = records.findIndex((r) => r.id === recordId);
        if (idx === -1) continue;
        const nextRecords = records.slice();
        nextRecords[idx] = mut(records[idx]!);
        const next = new Map(prev);
        next.set(appPath, nextRecords);
        return next;
      }
      return prev;
    };
    runsRef.current = apply(runsRef.current);
    setRunsByApp(apply);
  }, []);

  const addRecord = useCallback((record: RunRecord) => {
    const apply = (prev: Map<string, RunRecord[]>) => {
      const next = new Map(prev);
      next.set(record.appPath, [record, ...(prev.get(record.appPath) ?? [])].slice(0, MAX_RUNS_PER_APP));
      return next;
    };
    runsRef.current = apply(runsRef.current);
    setRunsByApp(apply);
  }, []);

  const dropRecord = useCallback((record: RunRecord) => {
    const apply = (prev: Map<string, RunRecord[]>) => {
      const records = prev.get(record.appPath);
      if (!records?.some((r) => r.id === record.id)) return prev;
      return new Map(prev).set(
        record.appPath,
        records.filter((r) => r.id !== record.id),
      );
    };
    runsRef.current = apply(runsRef.current);
    setRunsByApp(apply);
  }, []);

  // Tear down terminals whose record left state (evicted past the per-app cap).
  useEffect(() => {
    const live = new Set<string>();
    for (const records of runsByApp.values()) for (const r of records) live.add(r.id);
    for (const id of [...terminalTable.current.keys()]) if (!live.has(id)) disposeTerminal(id);
  }, [runsByApp, disposeTerminal]);

  /** Give a run its terminal: the app's byte channel from after the previous
   *  run's output. */
  const attachTerminal = useCallback(
    (record: RunRecord) => {
      const controller = controllerRef.current;
      if (!controller || terminalTable.current.has(record.id)) return;
      const previous = (runsRef.current.get(record.appPath) ?? []).find(
        (r) => r.id !== record.id && ios.current.has(r.id),
      );
      const io = controller.io(record.app, previous ? ios.current.get(previous.id)!.lastSeq() : 0);
      const terminal = new TerminalBuffer(io);
      ios.current.set(record.id, io);
      terminalTable.current.set(record.id, terminal);
      setTerminal(record.id, terminal);
      // The session publishes every app's ports; this run's are its app's own.
      const ports = appsRef.current.ports.get(record.app) ?? new Set<string>();
      const endpoints = controller.state.endpoints.filter((e) => ports.has(`${e.protocol}/${e.port}`));
      updateRecord(record.id, (r) => ({ ...r, hasTerminal: true, endpoints }));
    },
    [setTerminal, updateRecord],
  );

  /** Give a run its runner id, and its terminal. */
  const attachRun = useCallback(
    (record: RunRecord, runId: string) => {
      updateRecord(record.id, (r) => ({ ...r, runId }));
      attachTerminal(record);
    },
    [attachTerminal, updateRecord],
  );

  /** The run an app's events belong to: its live one, else its latest started. */
  const currentRecord = useCallback((appPath: string, runId?: string): RunRecord | null => {
    const records = runsRef.current.get(appPath) ?? [];
    if (runId) {
      const exact = records.find((r) => r.runId === runId);
      if (exact) return exact;
    }
    return records.find((r) => r.status.kind === "running" || r.status.kind === "starting") ?? records.find((r) => r.runId) ?? null;
  }, []);

  const controlPlaneName = () => bindingRef.current?.controlPlane.name ?? "";

  // The runs cleared from this workspace session's history, read once per session.
  const clearedRef = useRef<{ key: string; ids: Set<string> } | null>(null);
  const clearedNow = (): { ids: Set<string>; workspaceKey: string; sessionId: string } | null => {
    const workspaceKey = bindingRef.current?.workspaceKey;
    const sessionId = controllerRef.current?.state.sessionId;
    if (workspaceKey === undefined || !sessionId) return null;
    const key = `${workspaceKey}\n${sessionId}`;
    if (clearedRef.current?.key !== key) clearedRef.current = { key, ids: clearedRuns(workspaceKey, sessionId) };
    return { ids: clearedRef.current.ids, workspaceKey, sessionId };
  };
  const clearedNowRef = useRef(clearedNow);
  clearedNowRef.current = clearedNow;

  // The runs the user stopped in this workspace session, read once per session.
  const stoppedRef = useRef<{ key: string; ids: Set<string> } | null>(null);
  const stoppedNow = (): Set<string> | null => {
    const workspaceKey = bindingRef.current?.workspaceKey;
    const sessionId = controllerRef.current?.state.sessionId;
    if (workspaceKey === undefined || !sessionId) return null;
    const key = `${workspaceKey}\n${sessionId}`;
    if (stoppedRef.current?.key !== key) stoppedRef.current = { key, ids: stoppedRuns(workspaceKey, sessionId) };
    return stoppedRef.current.ids;
  };
  const stoppedNowRef = useRef(stoppedNow);
  stoppedNowRef.current = stoppedNow;

  /** The app's byte channel goes on to its next run: an ended run's terminal
   *  stops listening once its trailing output has arrived, keeping what it
   *  recorded. */
  const releaseTerminal = useCallback((recordId: string) => {
    setTimeout(() => {
      for (const records of runsRef.current.values()) {
        const record = records.find((r) => r.id === recordId);
        // A replay of the session's stream may have shown it live again.
        if (record && isRunLive(record.status)) return;
      }
      terminalTable.current.get(recordId)?.dispose();
    }, RUN_OUTPUT_GRACE_MS);
  }, []);

  /** A run that is over without an ending this page saw. A queued one waits on
   *  the session and is not over. */
  const endLost = useCallback(
    (record: RunRecord, reason: string) => {
      if (record.status.kind !== "running" && record.status.kind !== "starting") return;
      releaseTerminal(record.id);
      updateRecord(record.id, (r) => ({
        ...r,
        progress: null,
        status: r.stopRequested ? { kind: "stopped" } : { kind: "ended", reason },
      }));
    },
    [releaseTerminal, updateRecord],
  );
  const endLostRef = useRef(endLost);
  endLostRef.current = endLost;

  const applyEvent = useCallback(
    (event: RunEvent) => {
      if (event.type === "status") {
        // A session that is not running runs nothing.
        if (event.status.kind === "running") return;
        const reason =
          event.status.kind === "failed"
            ? `the session failed: ${event.status.message}`
            : event.status.kind === "stopped"
              ? "the session was deleted"
              : SESSION_RESTARTED;
        for (const records of runsRef.current.values()) for (const record of records) endLost(record, reason);
        return;
      }
      if (event.type === "progress" && event.app === undefined) return;
      const appPath = appsRef.current.byName.get(event.app ?? "");
      if (!appPath) return;

      if (event.type === "app") {
        if (event.state === "running") {
          const records = runsRef.current.get(appPath) ?? [];
          const known = records.find((r) => r.runId === event.runId);
          // A Run whose start was sent and not answered yet; one still waiting
          // in the session is not this run, which a replay may name.
          const sent = controllerRef.current?.isWaiting(event.app) === false;
          const waiting =
            known ?? (sent ? records.find((r) => !r.runId && (r.status.kind === "starting" || r.status.kind === "queued")) : undefined);
          if (waiting) {
            if (!waiting.runId) attachRun(waiting, event.runId);
            updateRecord(waiting.id, (r) => ({ ...r, status: { kind: "running" }, progress: null }));
            return;
          }
          // A run this page did not start: one live before a reload, or a
          // rerun another client asked for — unless its history was cleared of it.
          if (clearedNowRef.current()?.ids.has(event.runId)) return;
          const adopted = newRecord({
            appPath,
            app: event.app,
            controlPlaneName: controlPlaneName(),
            status: { kind: "running" },
            requestedTelo: appsRef.current.telo.get(event.app),
            startedAt: null,
          });
          // The replay says a run ended, never that the user stopped it: this
          // device remembers that.
          const stopped = stoppedNowRef.current()?.has(event.runId) === true;
          addRecord({ ...adopted, runId: event.runId, adopted: true, ...(stopped ? { stopRequested: true } : {}) });
          // A replayed run that ended long ago arrives with its ending right
          // behind it; only one still running gets a terminal.
          setTimeout(() => {
            const current = (runsRef.current.get(appPath) ?? []).find((r) => r.id === adopted.id);
            // A replay after a resume can name runs of a session that is not up yet.
            if (current && current.status.kind === "running" && controllerRef.current?.state.status?.kind === "running") {
              attachTerminal(current);
            }
          }, ADOPTED_TERMINAL_DELAY_MS);
          return;
        }
        const ended = event.ended;
        if (!ended) {
          // A ready slot runs nothing, whatever became of the run it held.
          for (const record of runsRef.current.get(appPath) ?? []) {
            if (record.status.kind === "running") endLost(record, SESSION_RESTARTED);
          }
          return;
        }
        const record = (runsRef.current.get(appPath) ?? []).find((r) => r.runId === ended.runId);
        if (!record) return;
        // The runner's own account of a run lost with its session says no more
        // than what is already shown.
        if (record.status.kind === "ended" && ended.code === undefined && ended.signal === undefined) return;
        releaseTerminal(record.id);
        updateRecord(record.id, (r) => ({
          ...r,
          progress: null,
          status: r.stopRequested
            ? { kind: "stopped" }
            : ended.code !== undefined
              ? { kind: "exited", code: ended.code }
              : ended.signal !== undefined
                ? { kind: "signalled", signal: ended.signal }
                : { kind: "failed", message: ended.reason ?? "The run ended." },
        }));
        return;
      }

      const record = currentRecord(appPath);
      if (!record) return;
      switch (event.type) {
        case "openUrl":
          if (!isRunLive(record.status)) return;
          waitingOpenRef.current.push({ recordId: record.id, event });
          drainOpenRef.current();
          return;
        case "progress":
          updateRecord(record.id, (r) =>
            r.status.kind === "starting" || r.status.kind === "queued" ? { ...r, progress: { phase: event.phase, message: event.message } } : r,
          );
          return;
        case "debug":
          if (!isEventFrame(event.frame)) return;
          updateRecord(record.id, (r) => appendDebugFrames(r, [event.frame]));
          return;
        case "reachability":
          updateRecord(record.id, (r) => ({
            ...r,
            portReachability: new Map(r.portReachability).set(event.port, event.state),
          }));
          return;
        case "route": {
          // The session origin's route (no port) is the workspace session's.
          const port = event.port;
          if (port === undefined) return;
          // Kept apart from reachability on purpose: an unprogrammed route is
          // the one failure where the port answers the runner and the URL the
          // user was handed does not.
          updateRecord(record.id, (r) => ({
            ...r,
            portRoutes: new Map(r.portRoutes).set(port, {
              state: event.state,
              host: event.host,
              ...(event.app ? { app: event.app } : {}),
              ...(event.reason ? { reason: event.reason } : {}),
            }),
          }));
          return;
        }
        case "run":
          updateRecord(record.id, (r) => ({
            ...r,
            runs: { ...r.runs, [event.app]: event },
            outcomeAt: { ...r.outcomeAt, [event.app]: Date.now() },
            ...(event.phase === "started"
              ? { reportedTelo: reportedAfter(r.reportedTelo, event.app, event.telo) }
              : {}),
          }));
          return;
        case "endpoints":
          updateRecord(record.id, (r) => {
            const removed = new Set((event.removed ?? []).map((e) => `${e.protocol}/${e.port}`));
            const endpoints = [...r.endpoints.filter((e) => !removed.has(`${e.protocol}/${e.port}`)), ...(event.added ?? [])];
            const unroutable = new Map(r.unroutablePorts);
            for (const entry of event.rejected ?? []) unroutable.set(entry.port, entry.reason);
            for (const entry of event.added ?? []) unroutable.delete(entry.port);
            const routes = new Map(r.portRoutes);
            for (const entry of event.removed ?? []) routes.delete(entry.port);
            return { ...r, endpoints, unroutablePorts: unroutable, portRoutes: routes };
          });
          return;
      }
    },
    [addRecord, attachRun, attachTerminal, currentRecord, endLost, releaseTerminal, updateRecord],
  );
  const drainOpenRef = useRef<() => void>(() => undefined);
  const applyEventRef = useRef(applyEvent);
  applyEventRef.current = applyEvent;

  const addOpenRequest = useCallback((request: OpenUrlRequest) => {
    setOpenUrlRequests((prev) => {
      if (prev.some((r) => r.id === request.id)) return prev;
      const next = [...prev, request];
      if (request.mode !== "notice") return next;
      // An adopted run under --watch can write a new address every reload: keep the newest.
      const own = next.filter((r) => r.mode === "notice" && r.recordId === request.recordId);
      if (own.length <= MAX_NOTICES_PER_RUN) return next;
      const dropped = new Set(own.slice(0, own.length - MAX_NOTICES_PER_RUN));
      return next.filter((r) => !dropped.has(r));
    });
  }, []);

  /** An address built for a live run: asked, shown, or opened as chosen before. */
  const settleOpen = useCallback(
    (record: RunRecord, event: OpenUrlEvent, address: string, host: string) => {
      const id = `${record.id}|${address}`;
      if (handledOpenRef.current.has(id)) return;
      handledOpenRef.current.add(id);
      trimHandled(handledOpenRef.current, record.id);
      const request: OpenUrlRequest = {
        id,
        recordId: record.id,
        appPath: record.appPath,
        app: record.app,
        reach: event.reach,
        address,
        host,
        mode: "confirm",
      };
      // Never asked: an address no port of the app's answers, or a run this
      // page did not start, whose request may be days old.
      if (event.reach === "unrouted" || record.adopted) {
        addOpenRequest({ ...request, mode: "notice" });
        // The notice lives in the dock, so the dock opens to show it.
        setDockByApp((prev) => {
          const cur = prev.get(record.appPath) ?? DEFAULT_DOCK;
          return cur.open ? prev : new Map(prev).set(record.appPath, { ...cur, open: true });
        });
        return;
      }
      const workspaceKey = bindingRef.current?.workspaceKey;
      if (isOwnPage(event.reach) && workspaceKey !== undefined && isAlwaysOpen(workspaceKey, record.app)) {
        // No gesture here: a browser may block the tab, and then the dialog asks.
        openWithoutGesture(address)
          .then((opened) => {
            if (!opened) addOpenRequest(request);
          })
          .catch((err: unknown) => toast.error("Couldn't open the app", { description: message(err) }));
        return;
      }
      addOpenRequest(request);
    },
    [addOpenRequest],
  );

  const drainOpen = useCallback(() => {
    const waiting: typeof waitingOpenRef.current = [];
    for (const item of waitingOpenRef.current) {
      let record: RunRecord | undefined;
      for (const records of runsRef.current.values()) record ??= records.find((r) => r.id === item.recordId);
      if (!record || !isRunLive(record.status)) continue;
      // A port request may name another app's port: resolve against the whole session.
      const sessionEndpoints = [...(controllerRef.current?.state.endpoints ?? [])];
      for (const records of runsRef.current.values()) for (const r of records) sessionEndpoints.push(...r.endpoints);
      const result = openAddressFor(item.event, sessionEndpoints, controllerRef.current?.runnerBaseUrl ?? null);
      if (result.kind === "waiting") waiting.push(item);
      else if (result.kind === "ready") settleOpen(record, item.event, result.address, result.host);
      else toast.error(`'${record.app}' asked to open an address Studio does not open`, { description: `${item.event.url}: ${result.reason}.` });
    }
    waitingOpenRef.current = waiting;
  }, [settleOpen]);
  drainOpenRef.current = drainOpen;

  // A run's endpoints may arrive after its request; and a run that ended
  // takes its requests with it.
  useEffect(() => {
    drainOpen();
    const live = new Set<string>();
    for (const records of runsByApp.values()) for (const r of records) if (isRunLive(r.status)) live.add(r.id);
    setOpenUrlRequests((prev) => {
      const kept = prev.filter((r) => live.has(r.recordId));
      return kept.length === prev.length ? prev : kept;
    });
  }, [runsByApp, drainOpen]);

  const answerOpenUrl = useCallback((id: string, answer: { open: boolean; always?: boolean }) => {
    const request = openUrlRequestsRef.current.find((r) => r.id === id);
    setOpenUrlRequests((prev) => prev.filter((r) => r.id !== id));
    if (!request || !answer.open) return;
    // Re-parsed: only an http(s) address is ever handed to the host.
    if (!parseWebUrl(request.address)) return;
    const workspaceKey = bindingRef.current?.workspaceKey;
    if (answer.always && isOwnPage(request.reach) && workspaceKey !== undefined) {
      try {
        setAlwaysOpen(workspaceKey, request.app);
      } catch (err) {
        toast.error("Couldn't remember the choice", { description: message(err) });
      }
    }
    void openExternal(request.address).catch((err: unknown) => toast.error("Couldn't open the app", { description: message(err) }));
  }, []);

  const updateDock = useCallback((appPath: string, mut: (prev: RunDockState) => RunDockState) => {
    setDockByApp((prev) => {
      const cur = prev.get(appPath) ?? DEFAULT_DOCK;
      const next = mut(cur);
      if (next.open === cur.open && next.height === cur.height && next.maximized === cur.maximized) return prev;
      const map = new Map(prev);
      map.set(appPath, next);
      return map;
    });
  }, []);
  const dockForApp = useCallback((appPath: string) => dockByApp.get(appPath) ?? DEFAULT_DOCK, [dockByApp]);
  const setDockOpen = useCallback(
    (appPath: string, open: boolean) => updateDock(appPath, (d) => ({ ...d, open })),
    [updateDock],
  );
  const setDockHeight = useCallback(
    (appPath: string, height: number) =>
      updateDock(appPath, (d) => ({ ...d, height: Math.max(RUN_DOCK_MIN_HEIGHT, height) })),
    [updateDock],
  );
  const setDockMaximized = useCallback(
    (appPath: string, maximized: boolean) => updateDock(appPath, (d) => ({ ...d, maximized })),
    [updateDock],
  );
  const restDock = useCallback(
    (appPath: string) => updateDock(appPath, (d) => ({ ...d, open: false, maximized: false })),
    [updateDock],
  );

  const setBlocker = useCallback((appPath: string, blocker: RunBlocker | null) => {
    setBlockerByApp((prev) => {
      if (blocker === null && !prev.has(appPath)) return prev;
      const next = new Map(prev);
      if (blocker === null) next.delete(appPath);
      else next.set(appPath, blocker);
      return next;
    });
  }, []);
  const blockerForApp = useCallback((appPath: string) => blockerByApp.get(appPath) ?? null, [blockerByApp]);
  const clearBlocker = useCallback((appPath: string) => setBlocker(appPath, null), [setBlocker]);
  const showBlocker = useCallback(
    (appPath: string, blocker: RunBlocker) => {
      setBlocker(appPath, blocker);
      setDockOpen(appPath, true);
    },
    [setBlocker, setDockOpen],
  );

  // Runs waiting before anything is started. They hold no record, and Stop
  // withdraws them.
  const runWaitsRef = useRef(new Map<string, { controller: AbortController; waitsFor: PreRunWait }>());
  const [runWaits, setRunWaits] = useState<ReadonlyMap<string, PreRunWait>>(new Map());
  const publishRunWaits = useCallback(() => {
    setRunWaits(new Map([...runWaitsRef.current].map(([appPath, wait]) => [appPath, wait.waitsFor])));
  }, []);
  const cancelRunWait = useCallback((appPath: string) => {
    runWaitsRef.current.get(appPath)?.controller.abort();
  }, []);
  const cancelAllRunWaits = useCallback(() => {
    for (const wait of runWaitsRef.current.values()) wait.controller.abort();
  }, []);
  const beginRunWait = useCallback(
    (appPath: string, waitsFor: PreRunWait): PendingRun | null => {
      if (runWaitsRef.current.has(appPath)) return null;
      const controller = new AbortController();
      runWaitsRef.current.set(appPath, { controller, waitsFor });
      publishRunWaits();
      setDockOpen(appPath, true);
      return {
        signal: controller.signal,
        end: () => {
          if (runWaitsRef.current.get(appPath)?.controller !== controller) return;
          runWaitsRef.current.delete(appPath);
          publishRunWaits();
        },
      };
    },
    [publishRunWaits, setDockOpen],
  );
  const runWaitFor = useCallback((appPath: string) => runWaits.get(appPath) ?? null, [runWaits]);

  const setSelectedRunForApp = useCallback((appPath: string, recordId: string) => {
    setSelectedRunIdByApp((prev) => {
      if (prev.get(appPath) === recordId) return prev;
      const next = new Map(prev);
      next.set(appPath, recordId);
      return next;
    });
  }, []);
  const forgetSelection = useCallback((match: (recordId: string) => boolean) => {
    setSelectedRunIdByApp((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const [appPath, recordId] of prev) {
        if (!match(recordId)) continue;
        next.delete(appPath);
        changed = true;
      }
      return changed ? next : prev;
    });
  }, []);

  // The last app set the editor computed, for a session bound after it.
  const desiredRef = useRef<DesiredAppSet | null>(null);
  // The bound session's events, held until the app set first settles: they
  // name apps by the set's names, which the engines' analysis decides.
  const heldEventsRef = useRef<RunEvent[] | null>(null);
  const runAppRef = useRef<(appPath: string, request: RunAppRequest) => Promise<void>>(async () => undefined);

  // A session let go of without being suspended, with what it was bound to:
  // suspended once a binding shows the workspace left it.
  const parkedRef = useRef<{ workspaceKey: string; controlPlaneKey: string; controller: WorkspaceSession } | null>(null);

  const suspendController = useCallback(async (controller: WorkspaceSession): Promise<void> => {
    try {
      await controller.suspend();
    } catch (err) {
      toast.error("Couldn't suspend the workspace's session", { description: message(err), duration: 10_000 });
    }
  }, []);

  // Lets go of the bound session, telling the runner nothing; parks it.
  const releaseSession = useCallback(() => {
    const old = controllerRef.current;
    const binding = bindingRef.current;
    controllerRef.current = null;
    bindingRef.current = null;
    heldEventsRef.current = null;
    cancelAllRunWaits();
    if (old && binding) {
      old.dispose();
      parkedRef.current = { workspaceKey: binding.workspaceKey, controlPlaneKey: binding.controlPlane.key, controller: old };
    }
    for (const id of [...terminalTable.current.keys()]) disposeTerminal(id);
    setRunsByApp(new Map());
    setSelectedRunIdByApp(new Map());
    setBlockerByApp(new Map());
    setOpenUrlRequests([]);
    waitingOpenRef.current = [];
    handledOpenRef.current = new Set();
    setSession(null);
  }, [disposeTerminal, cancelAllRunWaits]);

  const closeSession = useCallback(async (): Promise<void> => {
    releaseSession();
    const parked = parkedRef.current;
    parkedRef.current = null;
    if (parked) await suspendController(parked.controller);
  }, [releaseSession, suspendController]);

  // Suspends without unbinding: a sign-out that then fails leaves the session
  // to Try again; the rebind after a successful one disposes it.
  const suspendSessionOn = useCallback(async (key: string): Promise<void> => {
    if (bindingRef.current?.controlPlane.key !== key) return;
    try {
      await controllerRef.current?.suspendSession();
    } catch (err) {
      toast.error("Couldn't suspend the workspace's session", { description: message(err), duration: 10_000 });
    }
  }, []);

  const bindWorkspace = useCallback((binding: WorkspaceBinding | null) => {
    const previous = bindingRef.current;
    const sameSession =
      previous !== null &&
      binding !== null &&
      previous.workspaceKey === binding.workspaceKey &&
      previous.controlPlane === binding.controlPlane;
    if (sameSession) {
      bindingRef.current = binding;
      controllerRef.current?.setMode(binding.mode);
      return;
    }
    // A live binding replaced by another is a switch; after a let-go, only
    // another workspace or control plane is.
    const switched = previous !== null && binding !== null;
    releaseSession();
    if (!binding) return;
    const parked = parkedRef.current;
    parkedRef.current = null;
    if (
      parked &&
      (switched || parked.workspaceKey !== binding.workspaceKey || parked.controlPlaneKey !== binding.controlPlane.key)
    ) {
      void suspendController(parked.controller);
    }
    bindingRef.current = binding;
    const controller = new WorkspaceSession({
      workspaceKey: binding.workspaceKey,
      entry: binding.entry,
      controlPlane: binding.controlPlane,
      mode: binding.mode,
      termsAccepted: binding.termsAccepted,
      saveEntry: binding.saveEntry,
      bridge: binding.bridge,
      listener: {
        changed: () => {
          if (controllerRef.current === controller) setSession(controller.state);
        },
        event: (event) => {
          if (controllerRef.current !== controller) return;
          if (heldEventsRef.current) heldEventsRef.current.push(event);
          else applyEventRef.current(event);
        },
        runLost: (app, runId) => {
          const appPath = appsRef.current.byName.get(app);
          if (!appPath || controllerRef.current !== controller) return;
          const record = (runsRef.current.get(appPath) ?? []).find((r) => r.runId === runId);
          if (record) endLostRef.current(record, SESSION_RESTARTED);
        },
        rerun: (app) => {
          const appPath = appsRef.current.byName.get(app);
          const current = bindingRef.current;
          if (!appPath || !current || controllerRef.current !== controller) return;
          void current
            .prepareRun(appPath)
            .then((request) => (request ? runAppRef.current(appPath, request) : undefined))
            .catch((err: unknown) =>
              toast.error(`Couldn't start '${app}' again`, { description: message(err), duration: 10_000 }),
            );
        },
        syncFailed: (text) => toast.error(text, { duration: 10_000 }),
      },
    });
    controllerRef.current = controller;
    heldEventsRef.current = desiredRef.current?.settled ? null : [];
    const desired = desiredRef.current;
    if (desired) controller.setDesired(desired.apps.map((a) => a.spec), desired.settled, desired.versioned);
    setSession(controller.state);
    void controller.open();
  }, [releaseSession, suspendController]);

  // Let go of the session when the provider goes away, suspending nothing: the
  // runner suspends it once nothing subscribes.
  useEffect(
    () => () => {
      controllerRef.current?.dispose();
      cancelAllRunWaits();
      for (const terminal of terminalTable.current.values()) terminal.dispose();
    },
    [cancelAllRunWaits],
  );

  const acceptSessionTerms = useCallback((version: string) => controllerRef.current?.acceptTerms(version), []);
  const retrySession = useCallback(() => void controllerRef.current?.open(), []);
  const startSessionAnew = useCallback(async () => {
    await controllerRef.current?.startAnew();
  }, []);
  // Runs waiting for their app to join the app set, woken by every set.
  const setWaitersRef = useRef(new Set<(set: DesiredAppSet) => void>());
  const untilInAppSet = useCallback((appPath: string, signal: AbortSignal): Promise<boolean | null> => {
    const verdict = (set: DesiredAppSet | null): boolean | null =>
      set === null ? null : set.apps.some((a) => a.appPath === appPath) ? true : set.settled ? false : null;
    const now = verdict(desiredRef.current);
    if (now !== null) return Promise.resolve(now);
    if (signal.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const finish = (result: boolean | null) => {
        setWaitersRef.current.delete(waiter);
        signal.removeEventListener("abort", abort);
        resolve(result);
      };
      const waiter = (set: DesiredAppSet) => {
        const next = verdict(set);
        if (next !== null) finish(next);
      };
      const abort = () => finish(null);
      setWaitersRef.current.add(waiter);
      signal.addEventListener("abort", abort, { once: true });
    });
  }, []);

  const setDesiredApps = useCallback((set: DesiredAppSet) => {
    desiredRef.current = set;
    const next: AppIndex = { byPath: new Map(), byName: new Map(), telo: new Map(), ports: new Map() };
    for (const app of set.apps) {
      next.byPath.set(app.appPath, app.spec.name);
      next.byName.set(app.spec.name, app.appPath);
      next.ports.set(app.spec.name, new Set((app.spec.ports ?? []).map((p) => `${p.protocol}/${p.port}`)));
      if (app.spec.telo !== undefined) next.telo.set(app.spec.name, app.spec.telo);
    }
    appsRef.current = next;
    setApps(next);
    const held = set.settled ? heldEventsRef.current : null;
    if (held) {
      heldEventsRef.current = null;
      for (const event of held) applyEventRef.current(event);
    }
    controllerRef.current?.setDesired(
      set.apps.map((a) => a.spec),
      set.settled,
      set.versioned,
    );
    for (const waiter of [...setWaitersRef.current]) waiter(set);
  }, []);
  const setTurnActive = useCallback((active: boolean) => controllerRef.current?.setTurnActive(active), []);
  const syncWorkspace = useCallback(() => controllerRef.current?.sync(), []);
  const syncing = useCallback(() => controllerRef.current?.syncing ?? false, []);
  // Read from the ref, so a Run woken by a set change sees it before the render.
  const appNameOf = useCallback((appPath: string) => appsRef.current.byPath.get(appPath) ?? null, [apps]);
  const runIo = useCallback(() => controllerRef.current?.runIo ?? "tty", []);

  const runApp = useCallback(
    async (appPath: string, request: RunAppRequest) => {
      const controller = controllerRef.current;
      const app = appsRef.current.byPath.get(appPath);
      if (!controller || !app) throw new Error("This application is not part of the workspace's session.");
      setBlocker(appPath, null);
      setDockOpen(appPath, true);
      const record = newRecord({
        appPath,
        app,
        controlPlaneName: controlPlaneName(),
        status: { kind: "queued" },
        requestedTelo: appsRef.current.telo.get(app),
        startedAt: Date.now(),
      });
      addRecord(record);
      setSelectedRunForApp(appPath, record.id);
      try {
        const runId = await controller.run(app, request);
        const records = runsRef.current.get(appPath) ?? [];
        const current = records.find((r) => r.id === record.id);
        if (!current) return;
        if (controller.wasJoined(runId)) {
          // The app runs a run already, live before a reload: the Run is that run.
          const shown = records.find((r) => r.id !== record.id && r.runId === runId);
          if (shown) {
            dropRecord(current);
            setSelectedRunForApp(appPath, shown.id);
            return;
          }
          // Started before this page: its time is not known.
          updateRecord(record.id, (r) => ({ ...r, adopted: true, startedAt: null }));
        }
        if (!current.runId) attachRun(current, runId);
        updateRecord(record.id, (r) => (r.status.kind === "queued" ? { ...r, status: { kind: "starting" } } : r));
      } catch (err) {
        updateRecord(record.id, (r) => ({
          ...r,
          progress: null,
          status: err instanceof RunWithdrawnError ? { kind: "stopped" } : { kind: "failed", message: message(err) },
        }));
      }
    },
    [addRecord, attachRun, dropRecord, setBlocker, setDockOpen, setSelectedRunForApp, updateRecord],
  );
  runAppRef.current = runApp;

  const findRecord = (recordId: string): RunRecord | null => {
    for (const records of runsRef.current.values()) {
      const found = records.find((r) => r.id === recordId);
      if (found) return found;
    }
    return null;
  };

  /** Remember on this device that the user stopped a run, for the replay after a reload. */
  const rememberStopped = (runId: string): void => {
    const held = clearedNowRef.current();
    if (!held) return;
    stoppedNowRef.current()?.add(runId);
    try {
      rememberStoppedRun(held.workspaceKey, held.sessionId, runId);
    } catch (err) {
      toast.error("Couldn't remember the stopped run; a reload may show it as ended another way", { description: message(err) });
    }
  };

  /** Stop a run: a waiting one is withdrawn, a live one is ended by the runner
   *  and reads as stopped when its ending arrives. One the runner does not run
   *  is over already, and says so. A Stop that fails says so. */
  const stopRun = useCallback(
    async (recordId: string) => {
      const record = findRecord(recordId);
      const controller = controllerRef.current;
      if (!record || !controller || !isRunLive(record.status)) return;
      if (record.status.kind === "queued" && controller.withdraw(record.app)) return;
      updateRecord(recordId, (r) => ({ ...r, stopRequested: true }));
      try {
        const stopped = await controller.stop(record.app);
        if (stopped === null || (record.runId !== undefined && stopped !== record.runId)) {
          updateRecord(recordId, (r) => ({ ...r, stopRequested: false }));
          const current = findRecord(recordId);
          if (current) endLost(current, "the session no longer runs it");
        } else {
          rememberStopped(stopped);
        }
      } catch (err) {
        updateRecord(recordId, (r) => ({ ...r, stopRequested: false }));
        // Not in the session, or the session gone: nothing of it can be running.
        if (err instanceof SessionGoneError || (err instanceof RunnerRefusal && err.code === "unknown_app")) {
          const current = findRecord(recordId);
          if (current) endLost(current, "the session no longer holds this application");
          return;
        }
        toast.error("Couldn't stop the run", { description: message(err), duration: 10_000 });
      }
    },
    [endLost, updateRecord],
  );

  const reloadRun = useCallback(async (recordId: string) => {
    const record = findRecord(recordId);
    const controller = controllerRef.current;
    if (!record || !controller) return;
    await controller.reload(record.app);
  }, []);

  const removeRun = useCallback(
    (recordId: string) => {
      forgetSelection((id) => id === recordId);
      setRunsByApp((prev) => {
        let found = false;
        const next = new Map(prev);
        for (const [appPath, records] of prev) {
          if (!records.some((r) => r.id === recordId)) continue;
          found = true;
          next.set(
            appPath,
            records.filter((r) => r.id !== recordId),
          );
        }
        return found ? next : prev;
      });
    },
    [forgetSelection],
  );

  const clearRunsForApp = useCallback(
    (appPath: string) => {
      const records = runsByApp.get(appPath) ?? [];
      const cleared = records.filter((r) => !isRunLive(r.status));
      const clearedIds = new Set(cleared.map((r) => r.id));
      if (clearedIds.size === 0) return;
      // The session's history replays them after a reload: remembered as cleared.
      const runIds = cleared.flatMap((r) => (r.runId ? [r.runId] : []));
      const held = clearedNowRef.current();
      if (held && runIds.length > 0) {
        for (const id of runIds) held.ids.add(id);
        try {
          rememberClearedRuns(held.workspaceKey, held.sessionId, runIds);
        } catch (err) {
          toast.error("Couldn't remember the cleared runs; a reload shows them again", { description: message(err) });
        }
      }
      forgetSelection((id) => clearedIds.has(id));
      setRunsByApp((prev) => {
        const cur = prev.get(appPath);
        if (!cur) return prev;
        const kept = cur.filter((r) => !clearedIds.has(r.id));
        const next = new Map(prev);
        if (kept.length > 0) next.set(appPath, kept);
        else next.delete(appPath);
        return next;
      });
    },
    [runsByApp, forgetSelection],
  );

  const selectRun = useCallback(
    (recordId: string) => {
      const record = findRecord(recordId);
      if (!record) return;
      setBlocker(record.appPath, null);
      setSelectedRunForApp(record.appPath, recordId);
      setDockOpen(record.appPath, true);
    },
    [setBlocker, setSelectedRunForApp, setDockOpen],
  );

  const runsForApp = useCallback((appPath: string) => runsByApp.get(appPath) ?? [], [runsByApp]);
  const liveRunForApp = useCallback(
    (appPath: string) => (runsByApp.get(appPath) ?? []).find((r) => isRunLive(r.status)) ?? null,
    [runsByApp],
  );
  const latestRunForApp = useCallback((appPath: string) => (runsByApp.get(appPath) ?? [])[0] ?? null, [runsByApp]);
  const selectedRunForApp = useCallback(
    (appPath: string): RunRecord | null => {
      const records = runsByApp.get(appPath) ?? [];
      const selectedId = selectedRunIdByApp.get(appPath);
      const selected = selectedId ? records.find((r) => r.id === selectedId) : undefined;
      if (selected) return selected;
      return records.find((r) => isRunLive(r.status)) ?? records[0] ?? null;
    },
    [runsByApp, selectedRunIdByApp],
  );
  const isStartingApp = useCallback(
    (appPath: string) => (runsByApp.get(appPath) ?? []).some((r) => r.status.kind === "starting"),
    [runsByApp],
  );
  const runnerBaseUrl = useCallback(() => controllerRef.current?.runnerBaseUrl ?? null, []);
  const getTerminal = useCallback((recordId: string) => terminals.get(recordId) ?? null, [terminals]);

  const dockHasContent = useCallback(
    (appPath: string) => blockerByApp.has(appPath) || runWaits.has(appPath) || selectedRunForApp(appPath) !== null,
    [blockerByApp, runWaits, selectedRunForApp],
  );
  const dockFillsPane = useCallback(
    (appPath: string) => {
      const dock = dockForApp(appPath);
      return dock.maximized && dock.open && dockHasContent(appPath);
    },
    [dockForApp, dockHasContent],
  );

  // Geometry follows content, reconciled in ONE place: a maximized dock with
  // nothing in it would hide the view area with nothing left to bring it back.
  useEffect(() => {
    for (const [appPath, dock] of dockByApp) {
      if (!dock.open && !dock.maximized) continue;
      const hasContent = blockerByApp.has(appPath) || runWaits.has(appPath) || (runsByApp.get(appPath) ?? []).length > 0;
      if (!hasContent) restDock(appPath);
    }
  }, [dockByApp, runsByApp, blockerByApp, runWaits, restDock]);

  const forgetApp = useCallback(
    (appPath: string) => {
      // The application is gone, so nothing of it may keep running.
      cancelRunWait(appPath);
      const live = (runsRef.current.get(appPath) ?? []).find((r) => isRunLive(r.status));
      const controller = controllerRef.current;
      if (live && controller) {
        if (!controller.withdraw(live.app)) {
          void controller.stop(live.app).catch((err: unknown) =>
            toast.error("Couldn't stop a run of the deleted application", {
              description: `${appPath}: ${message(err)}`,
              duration: 10_000,
            }),
          );
        }
      }
      for (const record of runsRef.current.get(appPath) ?? []) disposeTerminal(record.id);
      setRunsByApp((prev) => {
        if (!prev.has(appPath)) return prev;
        const next = new Map(prev);
        next.delete(appPath);
        return next;
      });
      setBlocker(appPath, null);
      setDockByApp((prev) => {
        if (!prev.has(appPath)) return prev;
        const next = new Map(prev);
        next.delete(appPath);
        return next;
      });
      setSelectedRunIdByApp((prev) => {
        if (!prev.has(appPath)) return prev;
        const next = new Map(prev);
        next.delete(appPath);
        return next;
      });
    },
    [cancelRunWait, disposeTerminal, setBlocker],
  );

  const sessionAgent = useMemo((): SessionAgentState => {
    const controller = controllerRef.current;
    if (!session || !controller) return { kind: "none", reason: NO_SESSION_REASON };
    if (session.phase === "failed") return { kind: "none", reason: `The workspace's session is unavailable: ${session.problem ?? "unknown reason"}` };
    if (session.phase === "signed-out") return { kind: "none", reason: session.problem ?? NO_SESSION_REASON };
    if (session.agentOffered === false) {
      return {
        kind: "none",
        reason: `${bindingRef.current?.controlPlane.name ?? "This server"} offers no agent to run beside a workspace.`,
      };
    }
    if (bindingRef.current?.mode !== "agent") return { kind: "none", reason: NO_SESSION_REASON };
    if (session.agentUnavailable) return { kind: "none", reason: session.agentUnavailable };
    const view = session.agentView;
    if (view?.state === "unavailable" && view.notice) {
      return {
        kind: "unavailable",
        reason: view.notice,
        restarts: view.restarts,
        retry: view.retryable ? () => controller.retryAgent() : null,
      };
    }
    const agent = session.agent;
    const workspace = controller.workspace;
    if (!agent || !workspace || !session.sessionId) return { kind: "starting" };
    return {
      kind: "ready",
      agent: {
        sessionId: session.sessionId,
        baseUrl: agent.url ?? `http://${agent.host}:${agent.port}`,
        ...(agent.token ? { token: agent.token } : {}),
        ...(controller.runnerFetch ? { fetch: controller.runnerFetch } : {}),
        workspace,
      },
    };
  }, [session]);

  const value = useMemo<RunContextValue>(
    () => ({
      bindWorkspace,
      closeSession,
      suspendSessionOn,
      session,
      acceptSessionTerms,
      retrySession,
      startSessionAnew,
      setDesiredApps,
      setTurnActive,
      syncWorkspace,
      syncing,
      sessionAgent,
      appNameOf,
      runIo,
      runApp,
      stopRun,
      reloadRun,
      removeRun,
      clearRunsForApp,
      selectRun,
      runsForApp,
      liveRunForApp,
      latestRunForApp,
      selectedRunForApp,
      isStartingApp,
      runWaitFor,
      beginRunWait,
      cancelRunWait,
      untilInAppSet,
      blockerForApp,
      showBlocker,
      clearBlocker,
      dockForApp,
      dockHasContent,
      dockFillsPane,
      setDockOpen,
      setDockHeight,
      setDockMaximized,
      forgetApp,
      getTerminal,
      runnerBaseUrl,
      openUrlRequests,
      answerOpenUrl,
    }),
    [
      bindWorkspace,
      closeSession,
      suspendSessionOn,
      session,
      acceptSessionTerms,
      retrySession,
      startSessionAnew,
      setDesiredApps,
      setTurnActive,
      syncWorkspace,
      syncing,
      sessionAgent,
      appNameOf,
      runIo,
      runApp,
      stopRun,
      reloadRun,
      removeRun,
      clearRunsForApp,
      selectRun,
      runsForApp,
      liveRunForApp,
      latestRunForApp,
      selectedRunForApp,
      isStartingApp,
      runWaitFor,
      beginRunWait,
      cancelRunWait,
      untilInAppSet,
      blockerForApp,
      showBlocker,
      clearBlocker,
      dockForApp,
      dockHasContent,
      dockFillsPane,
      setDockOpen,
      setDockHeight,
      setDockMaximized,
      forgetApp,
      getTerminal,
      runnerBaseUrl,
      openUrlRequests,
      answerOpenUrl,
    ],
  );

  return <RunContextValue.Provider value={value}>{children}</RunContextValue.Provider>;
}

interface AppIndex {
  byPath: Map<string, string>;
  byName: Map<string, string>;
  telo: Map<string, string>;
  ports: Map<string, Set<string>>;
}

const EMPTY_APPS: AppIndex = { byPath: new Map(), byName: new Map(), telo: new Map(), ports: new Map() };

const NO_SESSION_REASON =
  "No agent serves this workspace — turn on Agent under Run on in the workspace menu, or set an agent URL in settings.";

function reportedAfter(
  reported: Record<string, string>,
  app: string,
  telo: string | undefined,
): Record<string, string> {
  const rest = Object.fromEntries(Object.entries(reported).filter(([name]) => name !== app));
  return telo === undefined ? rest : { ...rest, [app]: telo };
}

/** Append debug frames to a record, ring-capped at {@link MAX_DEBUG_FRAMES}. */
function appendDebugFrames(record: RunRecord, frames: DebugFrame[]): RunRecord {
  const combined = [...record.debugFrames, ...frames];
  const overflow = combined.length - MAX_DEBUG_FRAMES;
  return {
    ...record,
    debugFrames: overflow > 0 ? combined.slice(overflow) : combined,
    debugFrameSeq: record.debugFrameSeq + frames.length,
  };
}
