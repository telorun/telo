import { controlPlaneAddress } from "../control-plane/address";
import { LOCAL_PREFIXES } from "../storage-keys";

/**
 * How a workspace is used:
 *  - `agent`  — a session on its control plane, with the co-resident agent;
 *  - `manual` — a session on its control plane, no agent;
 *  - `device` — Edit only: no control plane is contacted at all.
 */
export type WorkspaceMode = "agent" | "manual" | "device";

/** Which control plane a workspace's sessions are on: the local stack the
 *  desktop shell starts (This computer), or one named by its normalized
 *  address. */
export type ControlPlaneBinding = { local: true } | { address: string };

/** An entry whose workspace holds sessions on a control plane. */
export interface BoundSessionEntry {
  mode: "agent" | "manual";
  workspace: string;
  controlPlane: ControlPlaneBinding;
  sessionId?: string;
  /** Whether opening the workspace wakes a suspended session by itself;
   *  absent, it does. `manual` leaves it suspended until a Run asks. */
  resume?: "auto" | "manual";
}

/**
 * What this device remembers about one workspace, under
 * `telo-studio:session:v2:<workspaceKey>`. `workspace` is the name a session
 * is created under; `controlPlane` and `sessionId` say where it lives.
 */
export type WorkspaceSessionEntry = { mode: "device"; workspace: string } | BoundSessionEntry;

/** The key a binding is known by — terms acceptance and the session state
 *  name it: `local`, or the address. */
export function bindingKey(binding: ControlPlaneBinding): string {
  return "local" in binding ? "local" : binding.address;
}

export function sameBinding(a: ControlPlaneBinding | null, b: ControlPlaneBinding | null): boolean {
  return a === b || (a !== null && b !== null && bindingKey(a) === bindingKey(b));
}

function keyOf(workspaceKey: string): string {
  return `${LOCAL_PREFIXES.session}${workspaceKey}`;
}

function optionalString(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && value !== "");
}

/** The binding a stored value names, or null when it names none this build
 *  takes: `{ local: true }` only on the desktop, an address only written the
 *  one way. */
function bindingOf(value: unknown, desktop: boolean): ControlPlaneBinding | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v);
  if (keys.length !== 1) return null;
  if (v.local === true) return desktop ? { local: true } : null;
  if (typeof v.address === "string" && controlPlaneAddress(v.address) === v.address) return { address: v.address };
  return null;
}

/** Reads a stored entry; null when the value is not one this build takes. */
export function parseWorkspaceSessionEntry(parsed: unknown, desktop: boolean): WorkspaceSessionEntry | null {
  if (!parsed || typeof parsed !== "object") return null;
  const e = parsed as Record<string, unknown>;
  if (typeof e.workspace !== "string" || e.workspace === "") return null;
  if (e.mode === "device") {
    if (e.controlPlane !== undefined || e.sessionId !== undefined) return null;
    return { mode: "device", workspace: e.workspace };
  }
  if (e.mode !== "agent" && e.mode !== "manual") return null;
  const controlPlane = bindingOf(e.controlPlane, desktop);
  if (!controlPlane) return null;
  if (!optionalString(e.sessionId)) return null;
  if (e.resume !== undefined && e.resume !== "auto" && e.resume !== "manual") return null;
  return {
    mode: e.mode,
    workspace: e.workspace,
    controlPlane,
    ...(e.sessionId !== undefined ? { sessionId: e.sessionId } : {}),
    ...(e.resume !== undefined ? { resume: e.resume } : {}),
  };
}

/** The stored entry, or null when the workspace was never opened here or the
 *  stored value is not one this build takes (a refused entry is absent). */
export function loadWorkspaceSessionEntry(workspaceKey: string, desktop: boolean): WorkspaceSessionEntry | null {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(keyOf(workspaceKey));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return parseWorkspaceSessionEntry(JSON.parse(raw), desktop);
  } catch {
    return null;
  }
}

/** Every workspace this device keeps an entry for, by workspace key. */
export function listWorkspaceSessionEntries(desktop: boolean): Array<{ workspaceKey: string; entry: WorkspaceSessionEntry }> {
  const found: Array<{ workspaceKey: string; entry: WorkspaceSessionEntry }> = [];
  const storage = window.localStorage;
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(LOCAL_PREFIXES.session)) keys.push(key);
  }
  for (const key of keys) {
    const workspaceKey = key.slice(LOCAL_PREFIXES.session.length);
    const entry = loadWorkspaceSessionEntry(workspaceKey, desktop);
    if (entry) found.push({ workspaceKey, entry });
  }
  return found;
}

/** Sign-out from a control plane: its sessions stay the account's, and this
 *  device forgets which each workspace bound to it holds — signed in again,
 *  the account finds them by listing. */
export function forgetSessionsOn(binding: ControlPlaneBinding, desktop: boolean): void {
  for (const { workspaceKey, entry } of listWorkspaceSessionEntries(desktop)) {
    if (entry.mode === "device" || !sameBinding(entry.controlPlane, binding) || entry.sessionId === undefined) continue;
    const next: BoundSessionEntry = { ...entry };
    delete next.sessionId;
    saveWorkspaceSessionEntry(workspaceKey, next);
  }
}

export function saveWorkspaceSessionEntry(workspaceKey: string, entry: WorkspaceSessionEntry): void {
  window.localStorage.setItem(keyOf(workspaceKey), JSON.stringify(entry));
}

/**
 * The name a new session is created under: a Telo Cloud working copy names its
 * project, so the same project matches on every device; any other workspace is
 * named by an id minted on this device.
 */
export function sessionWorkspaceName(cloudProjectId: string | null): string {
  return cloudProjectId ?? `device:${crypto.randomUUID()}`;
}

/** The entry a workspace gets the first time it opens: Agent on the build's
 *  default control plane, or Edit only where the build has none. */
export function defaultWorkspaceSessionEntry(
  workspace: string,
  defaultBinding: ControlPlaneBinding | null,
): WorkspaceSessionEntry {
  return defaultBinding ? { mode: "agent", workspace, controlPlane: defaultBinding } : { mode: "device", workspace };
}

/** `entry` in another mode: Edit only drops the binding; Agent or Manual keeps
 *  the entry's control plane, or takes `fallback` (none: stays Edit only). */
export function withMode(
  entry: WorkspaceSessionEntry,
  mode: WorkspaceMode,
  fallback: ControlPlaneBinding | null,
): WorkspaceSessionEntry {
  if (mode === "device") return { mode: "device", workspace: entry.workspace };
  if (entry.mode !== "device") return { ...entry, mode };
  return fallback ? { mode, workspace: entry.workspace, controlPlane: fallback } : entry;
}

/** `entry` bound to another control plane (null: Edit only); the session id
 *  belongs to the control plane it was had on, so it goes with a switch. */
export function withControlPlane(entry: WorkspaceSessionEntry, binding: ControlPlaneBinding | null): WorkspaceSessionEntry {
  if (!binding) return { mode: "device", workspace: entry.workspace };
  if (entry.mode !== "device" && sameBinding(entry.controlPlane, binding)) return entry;
  return {
    mode: entry.mode === "device" ? "agent" : entry.mode,
    workspace: entry.workspace,
    controlPlane: binding,
    ...(entry.mode !== "device" && entry.resume !== undefined ? { resume: entry.resume } : {}),
  };
}
