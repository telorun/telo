import type { AppSettings, EditorState, EditorTab, ViewId } from "./model";
import { migrateSettingsFields } from "./settings-field-migration";
import { LOCAL_KEYS, LOCAL_PREFIXES } from "./storage-keys";

/** What a workspace is stored in. */
export type WorkspaceBackend = "browser" | "folder" | "desktop" | "cloud";

const WORKSPACE_BACKENDS: ReadonlySet<unknown> = new Set<WorkspaceBackend>([
  "browser",
  "folder",
  "desktop",
  "cloud",
]);

const KEY = LOCAL_KEYS.uiState;
const SETTINGS_KEY = LOCAL_KEYS.settings;

const TERMS_KEY = LOCAL_KEYS.acceptedTerms;

/** Accepted terms versions, keyed by control plane binding (`local`, or the
 *  address). Each control plane advertises its own terms and version, so
 *  binding a workspace to another one (or its operator bumping the version)
 *  asks again. */
type AcceptedTermsMap = Record<string, string>;

function loadAcceptedTerms(): AcceptedTermsMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(TERMS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as AcceptedTermsMap;
  } catch {
    return {};
  }
}

/** Whether `version` of the terms of the control plane `bindingKey` names has
 *  been accepted. Read synchronously so the run flow can gate without a flash. */
export function isTermsAcceptedFor(bindingKey: string, version: string): boolean {
  return loadAcceptedTerms()[bindingKey] === version;
}

export function acceptTermsFor(bindingKey: string, version: string): void {
  if (typeof window === "undefined") return;
  try {
    const map = loadAcceptedTerms();
    map[bindingKey] = version;
    window.localStorage.setItem(TERMS_KEY, JSON.stringify(map));
  } catch {
    /* localStorage unavailable — the gate will simply show again next time */
  }
}

const VALID_VIEWS: Set<string> = new Set<ViewId>(["topology", "outline", "source", "run"]);

/** Views a persisted hint may still name: "deployment" preceded the Variables tab,
 *  and four separate lists preceded the Outline tab. A hint from before either
 *  change still says where the user was, so it is mapped rather than dropped. */
const RENAMED_VIEWS: Record<string, ViewId> = {
  deployment: "run",
  imports: "outline",
  definitions: "outline",
  resources: "outline",
  kinds: "outline",
};

function normalizeView(view: string | undefined): string {
  if (view && RENAMED_VIEWS[view]) return RENAMED_VIEWS[view];
  return view && VALID_VIEWS.has(view) ? view : "topology";
}

// Only lightweight cross-session state is persisted. The workspace itself
// is rebuilt by `loadWorkspace` on launch, not serialized.
interface PersistedState {
  rootDir: string | null;
  /** Which backend the root belongs to; absent in a hint written before it was
   *  recorded. A root alone cannot say: a picked folder named `workspace` has
   *  the browser-stored workspace's root. */
  backend?: WorkspaceBackend;
  /** The user closed the workspace: nothing is reopened on the next launch,
   *  not even a browser-stored workspace found by its files. */
  closed?: boolean;
  /** What the editor showed in the workspace the user closed, so opening that
   *  workspace again brings back every tab. */
  closedView?: ClosedWorkspaceView;
  activeModulePath: string | null;
  activeView?: string;
  openTabs?: EditorTab[];
  activeTabId?: string | null;
  expandedDirs?: string[];
}

/** The editor's view of a workspace at the moment it was closed. */
export interface ClosedWorkspaceView {
  rootDir: string;
  activeModulePath: string | null;
  activeView: string;
  openTabs: EditorTab[];
  activeTabId: string | null;
  expandedDirs: string[];
}

/** Runtime guard for a persisted tab — localStorage may hold corrupted or
 *  hand-edited data that violates the type, so validate element shape before
 *  trusting it. */
function isValidTab(t: unknown): t is EditorTab {
  if (typeof t !== "object" || t === null) return false;
  const tab = t as { type?: unknown; path?: unknown };
  return (tab.type === "module" || tab.type === "file") && typeof tab.path === "string";
}

export function saveState(state: EditorState): void {
  if (typeof window === "undefined") return;
  try {
    // Only overwrite the persisted `rootDir` when state has a workspace.
    // A transient null (init failure, error state, async-load gap) must not
    // clobber the last-known rootDir — that would lose the auto-restore
    // hint and silently strand the user's localStorage workspace files.
    let prev: PersistedState | null = null;
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) prev = JSON.parse(raw) as PersistedState;
    } catch {
      // ignore — treat as no prior state
    }
    const persisted: PersistedState = {
      rootDir: state.workspace?.rootDir ?? prev?.rootDir ?? null,
      ...(prev?.backend ? { backend: prev.backend } : {}),
      ...(!state.workspace && prev?.closed
        ? { closed: true, ...(prev.closedView ? { closedView: prev.closedView } : {}) }
        : {}),
      activeModulePath: state.activeModulePath,
      activeView: state.activeView,
      openTabs: state.openTabs,
      activeTabId: state.activeTabId,
      expandedDirs: state.expandedDirs,
    };
    localStorage.setItem(KEY, JSON.stringify(persisted));
  } catch {
    // localStorage may be full or unavailable — fail silently
  }
}

export function loadPersistedState(): PersistedState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(KEY);
    const data = raw ? (JSON.parse(raw) as PersistedState) : null;
    const detected = data?.rootDir ? null : data?.closed ? null : detectStoredWorkspaceRoot();
    const backend = WORKSPACE_BACKENDS.has(data?.backend)
      ? data?.backend
      : detected
        ? "browser"
        : undefined;
    return {
      rootDir: data?.rootDir ?? detected,
      ...(backend ? { backend } : {}),
      activeModulePath: data?.activeModulePath ?? null,
      activeView: normalizeView(data?.activeView),
      openTabs: Array.isArray(data?.openTabs) ? data.openTabs.filter(isValidTab) : [],
      activeTabId: typeof data?.activeTabId === "string" ? data.activeTabId : null,
      expandedDirs: Array.isArray(data?.expandedDirs)
        ? data.expandedDirs.filter((d): d is string => typeof d === "string")
        : [],
    };
  } catch {
    return null;
  }
}

/** Records which backend the workspace being opened lives in, so the next launch
 *  restores it by that backend rather than by its root. */
export function recordWorkspaceBackend(backend: WorkspaceBackend): void {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(KEY);
    const prev = raw ? (JSON.parse(raw) as PersistedState) : null;
    const next: PersistedState = prev ?? { rootDir: null, activeModulePath: null };
    localStorage.setItem(KEY, JSON.stringify({ ...next, backend }));
  } catch {
    // localStorage may be full or unavailable — the hint is best-effort
  }
}

/** Records that the user closed the workspace. `saveState` deliberately keeps
 *  the last root through a workspace-less state, since that is usually a
 *  transient gap — so a deliberate close has to say so itself. */
export function forgetWorkspaceRoot(): void {
  if (typeof window === "undefined") return;
  const prev = readPersisted();
  const closedView: ClosedWorkspaceView | undefined = prev?.rootDir
    ? {
        rootDir: prev.rootDir,
        activeModulePath: prev.activeModulePath ?? null,
        activeView: normalizeView(prev.activeView),
        openTabs: Array.isArray(prev.openTabs) ? prev.openTabs.filter(isValidTab) : [],
        activeTabId: typeof prev.activeTabId === "string" ? prev.activeTabId : null,
        expandedDirs: Array.isArray(prev.expandedDirs)
          ? prev.expandedDirs.filter((d): d is string => typeof d === "string")
          : [],
      }
    : prev?.closedView;
  const persisted: PersistedState = {
    rootDir: null,
    activeModulePath: null,
    closed: true,
    ...(closedView ? { closedView } : {}),
  };
  localStorage.setItem(KEY, JSON.stringify(persisted));
}

/** The view the user left when they closed the workspace at `rootDir`, or null
 *  when the last one closed was another. */
export function loadClosedWorkspaceView(rootDir: string): ClosedWorkspaceView | null {
  if (typeof window === "undefined") return null;
  const view = readPersisted()?.closedView;
  return view?.rootDir === rootDir ? view : null;
}

function readPersisted(): PersistedState | null {
  const raw = localStorage.getItem(KEY);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as PersistedState;
  } catch (err) {
    console.warn(`Ignoring unreadable editor state stored at ${KEY}:`, err);
    return null;
  }
}

/** Best-effort recovery hint: if any `telo-studio:workspace:` keys exist
 *  under `/workspace` (the LocalStorageAdapter's default root in
 *  `openWorkspaceDirectory`), return `/workspace` so studio offers to
 *  reopen them. Covers the recovery case where the persisted `rootDir`
 *  hint was lost (init-time error, partial migration, etc.) but the user's
 *  workspace files are still stored in localStorage. */
function detectStoredWorkspaceRoot(): string | null {
  return browserWorkspaceHasFiles() ? "/workspace" : null;
}

/** Whether the browser-stored workspace holds any file. */
export function browserWorkspaceHasFiles(): boolean {
  if (typeof window === "undefined") return false;
  const PREFIX = `${LOCAL_PREFIXES.workspace}/workspace/`;
  for (let i = 0; i < window.localStorage.length; i++) {
    const k = window.localStorage.key(i);
    if (k && k.startsWith(PREFIX)) return true;
  }
  return false;
}

export function clearState(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

export function saveSettings(settings: AppSettings): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* ignore */
  }
}

export function loadSettings(): AppSettings | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return null;
    return migrateSettingsFields(JSON.parse(raw) as AppSettings);
  } catch {
    return null;
  }
}
