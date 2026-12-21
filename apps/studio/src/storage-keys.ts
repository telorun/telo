/** Every browser-storage key studio writes, declared once.
 *
 *  Scheme: `telo-studio:<area>[:<sub>][:v<N>][:<variable>]` — one separator
 *  throughout, the version segment closing the fixed part of the key (a
 *  variable segment can contain anything, so a version after it is
 *  unreadable), and an area name that says what the data is rather than which
 *  module stores it.
 *
 *  Declared here rather than beside each reader because the legacy-key
 *  migration has to name every one of them: two copies of a key with nothing
 *  keeping them in agreement means bumping a version suffix in one place
 *  leaves the migration writing to a key no reader looks at — silent, and
 *  unrecoverable, since a one-shot migration gets one chance.
 *
 *  Split by STORE because the two are not interchangeable: run resume cursors
 *  are per-tab state in `sessionStorage`, everything else is `localStorage`.
 *  A key listed under the wrong one is a key that is never found.
 */

/** `localStorage`, whole keys. */
export const LOCAL_KEYS = {
  /** Cross-session UI focus: root dir, open tabs, active view. */
  uiState: "telo-studio:ui-state:v2",
  settings: "telo-studio:settings:v1",
  /** Accepted session terms, keyed by control plane binding (`local`, or the
   *  address). */
  acceptedTerms: "telo-studio:accepted-terms",
  colorMode: "telo-studio:color-mode",
  /** Whether the explorer sidebar is collapsed to a rail: `"true"` or absent. */
  sidebarCollapsed: "telo-studio:sidebar-collapsed:v1",
  /** The width in px the user dragged the topology's detail panel to; absent while it keeps its natural one. */
  detailPanelWidth: "telo-studio:detail-panel-width:v1",
  previewNoticeDismissed: "telo-studio:preview-notice-dismissed:v1",
  agentSettings: "telo-studio:agent:settings:v1",
  /** The last catalog of telo versions read from the engine registry, for
   *  choosing an engine offline. */
  engineCatalog: "telo-studio:engine-catalog:v1",
  /** The Telo Cloud working copies on this device: user, org, project,
   *  branch and base commit of each. Their files are not in `localStorage`. */
  cloudWorkingCopies: "telo-studio:cloud:working-copies:v1",
} as const;

/** `localStorage`, key prefixes — the tail is a workspace path or an id. */
export const LOCAL_PREFIXES = {
  workspace: "telo-studio:workspace:",
  /** A directory of the browser workspace, one entry per directory path — files
   *  imply their directories, so only a folder with nothing in it is recorded. */
  workspaceDir: "telo-studio:workspace-dir:",
  /** Undo/redo stack, one entry per workspace root. */
  history: "telo-studio:history:v1:",
  /** Transcripts an earlier Studio stored per conversation. Nothing writes them
   *  now — the agent's journal is the transcript — and they are deleted on load. */
  agentChat: "telo-studio:agent:chat:",
  /** The workspace's last-opened agent conversation, `{ id }`. */
  agentConv: "telo-studio:agent:conv:",
  /** The agent composer's unsent text and queued message. The tail is
   *  `conversation:<id>`, or `workspace:<root>` before a conversation exists. */
  agentComposer: "telo-studio:agent:composer:v1:",
  /** The `telo.version` setting, one per workspace root. */
  teloVersion: "telo-studio:telo-version:v1:",
  /** A workspace's mode, control plane and session — `{ mode, workspace,
   *  controlPlane?, sessionId?, resume? }` — one entry per workspace root. */
  session: "telo-studio:session:v2:",
  /** The entries an earlier Studio kept per runner; rewritten as `session`
   *  entries and deleted on load (`run/session-entry-migration.ts`). */
  sessionV1: "telo-studio:session:v1:",
  /** "Always open this app" answers: the tail is `<workspace key>:<app name>`,
   *  both URI-encoded. */
  openApp: "telo-studio:open-app:v1:",
  /** The runs a workspace's run history was cleared of, `{ sessionId, runIds }`,
   *  hidden when the session's replayed history names them again; the tail is
   *  the workspace key, URI-encoded. */
  clearedRuns: "telo-studio:cleared-runs:v1:",
  /** The runs the user stopped, `{ sessionId, runIds }`, read as stopped when
   *  the session's replay reports their ending; the tail is the workspace key,
   *  URI-encoded. */
  stoppedRuns: "telo-studio:stopped-runs:v1:",
  /** Auto resolutions of each module's telo version, one entry per workspace root. */
  engineResolutions: "telo-studio:engine-resolutions:v1:",
} as const;

/** `sessionStorage`, key prefixes — the tail is a run session id. Per-tab
 *  resume cursors an earlier Studio kept; nothing reads them now (a session's
 *  event stream and each run's terminal replay from the runner's own buffer),
 *  and they are named only for the legacy-key migration. */
export const SESSION_PREFIXES = {
  runIoSeq: "telo-studio:run:io-seq:",
  runSseEventId: "telo-studio:run:sse-event-id:",
} as const;

/** `sessionStorage`, whole keys. */
export const SESSION_KEYS = {
  /** A control plane sign-in in progress in this tab — `{ address, state,
   *  verifier, redirectUri }` — read back when the authorization returns. */
  controlPlaneSignIn: "telo-studio:control-plane:sign-in:v1",
} as const;
