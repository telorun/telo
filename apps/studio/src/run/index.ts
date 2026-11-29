export type {
  AppRunStatus,
  EnvFileProblem,
  MissingConfigEntry,
  RunBlocker,
  RunDockState,
  RunRecord,
  UnavailableRun,
  WorkspaceBinding,
} from "./context";
export { RunProvider, isRunLive, useRun } from "./context";
export type {
  AvailabilityAction,
  AvailabilityReport,
  ConfigIssue,
  RunAdapter,
  RunAppRequest,
  RunEvent,
  RunIo,
  RunIoConnection,
  RunIoHandlers,
  RunnerCapabilities,
  RunnerTerms,
  RunStatus,
  SessionPort,
  WorkspaceChangeSet,
} from "./types";
export { TeloVersionRefusedError, TermsRequiredError } from "./types";
export { runVersionFor } from "./run-version";
export {
  desiredAppSet,
  referenceOutsideWorkspace,
  workspaceApplications,
  type DesiredAppSet,
  type WorkspaceApplication,
} from "./session-apps";
export { AGENT_APP_NAME, type WorkspaceIdentity, type WorkspaceSessionState } from "./workspace-session";
export {
  entryResumeSecretStore,
  forgetIdentitySessions,
  listWorkspaceSessionEntries,
  loadWorkspaceSessionEntry,
  newWorkspaceSessionEntry,
  saveWorkspaceSessionEntry,
  type WorkspaceMode,
  type WorkspaceSessionEntry,
} from "./workspace-session-entry";
export { type ResumeSecretStore } from "./runner-credentials";
export { desktopResumeSecretStore } from "./desktop-resume-secret-store";
export { adoptDeviceSessions, type AdoptionTarget } from "./session-adoption";
export { pageDpopKeyStore, pageWorkspaceIdentity } from "./page-workspace-identity";
export { registry } from "./registry";
export { runBarShowsSession } from "./ui/SessionStatusChip";
export { RunBar } from "./ui/RunBar";
export { RunDock } from "./ui/RunDock";
export { RunSettingsSection } from "./ui/RunSettingsSection";
export { RunStatusChip } from "./ui/RunStatusChip";

import { isTauri } from "@tauri-apps/api/core";
import { registry } from "./registry";
import { localCliAdapter } from "./adapters/local-cli/adapter";
import { localDockerAdapter } from "./adapters/local-docker/adapter";
import { httpRunnerAdapter } from "./adapters/http-runner/adapter";

/** Registers all built-in adapter *types* with the registry exactly once.
 *  Called from the editor entry point; idempotent so re-mounting the
 *  provider during HMR doesn't double-register. Runner *instances* (the
 *  user-managed list) live in settings, not here.
 *
 *  The two local adapters only work inside a Tauri window — their supervisors
 *  `invoke()` a Rust command that has no target in a plain browser, so
 *  registering one outside that environment would let the user open a config
 *  form that throws on every probe. When `isTauri()` is false we skip them.
 *
 *  The http-runner adapter is an HTTP client and works in both Tauri and
 *  plain-browser contexts — always registered. It serves docker-runner,
 *  k8s-runner, and Telo Cloud via the same `/v1` contract. */
export function setupAdapters(): void {
  if (isTauri() && !registry.get(localCliAdapter.id)) {
    registry.register(localCliAdapter);
  }
  if (isTauri() && !registry.get(localDockerAdapter.id)) {
    registry.register(localDockerAdapter);
  }
  if (!registry.get(httpRunnerAdapter.id)) {
    registry.register(httpRunnerAdapter);
  }
}
