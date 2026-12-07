import { invoke } from "@tauri-apps/api/core";

import { RunnerTokenSource } from "../run/runner-token";
import { shellError, shellTokenHolder } from "../run/shell-token-holder";
import type { WorkspaceIdentity } from "../run/workspace-session";
import type { DesktopKeyStore } from "./desktop-key-store";
import { signInIdentity } from "./workspace-identity";

/**
 * The desktop shell's control planes (`src-tauri/src/control_planes.rs`): the
 * list it keeps in `control-planes.json`, the sign-in it runs in the system
 * browser, and the tokens it refreshes with the webview's proofs. The
 * webview holds each sign-in's key (`desktop-key-store.ts`) and its access
 * tokens in memory; the refresh token stays in the OS credential store.
 */

/** Told to every window when the list or a sign-in changes; `signedIn` names a fresh sign-in's address. */
export const CONTROL_PLANES_CHANGED = "control-planes-changed";
export const ADD_CONTROL_PLANE_PREFILL = "add-control-plane-prefill";
/** The Add control plane window's page. */
export const ADD_CONTROL_PLANE_HASH = "#add-control-plane";

export interface ControlPlanesChanged {
  signedIn?: string;
}

/** One entry of `control-planes.json`, and whether the shell holds its sign-in. */
export interface ShellControlPlane {
  address: string;
  title: string;
  /** The pinned private CA's SHA-256, or null. */
  ca: string | null;
  signedIn: boolean;
}

/** What the Add control plane window shows before signing in. */
export interface InspectedControlPlane {
  address: string;
  name: string;
  ca: string | null;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw shellError(err);
  }
}

export const desktopShell = {
  list: () => call<ShellControlPlane[]>("control_planes_list"),
  inspect: (address: string) => call<InspectedControlPlane>("control_plane_inspect", { address }),
  signOut: (address: string) => call<void>("control_plane_sign_out", { address }),
  remove: (address: string) => call<void>("control_plane_remove", { address }),
  /** Opens (or brings forward) the Add control plane window, `address` filled in. */
  openAddWindow: (address?: string) => call<void>("control_plane_add_window", { address: address ?? null }),
  /** The address the Add window opened for, taken once. */
  prefill: () => call<string | null>("control_plane_add_prefill"),
  /** Quits the local stack, deletes its root, the list and every credential under `com.telo.studio`, then quits. */
  removeLocalData: () => call<void>("remove_local_data"),
};

/**
 * A listed control plane's sign-in as the editor uses it: access tokens the
 * shell refreshes with proofs signed by the webview's key for that control
 * plane, so they are bound to that key.
 */
export function desktopControlPlaneIdentity(address: string, keys: DesktopKeyStore): WorkspaceIdentity {
  const key = () => keys.key(address);
  const tokens = new RunnerTokenSource(shellTokenHolder("control_plane_token", (resource) => ({ address, resource })), key);
  return signInIdentity({ issuer: address, tokens, key });
}

/**
 * The Add control plane window's sign-in: a new key for the sign-in, a proof
 * for the shell to authorize it in the system browser, the next proof for the
 * shell to redeem the code with, and — only once that answered a token — the
 * key made the control plane's.
 */
export async function signInThroughShell(
  entry: { address: string; title: string; ca: string | null },
  keys: DesktopKeyStore,
): Promise<void> {
  const candidate = await keys.candidate(entry.address);
  const source = new RunnerTokenSource(
    shellTokenHolder("control_plane_sign_in", () => ({ address: entry.address, title: entry.title, ca: entry.ca })),
    async () => candidate,
  );
  await source.token(entry.address);
  await keys.commit(entry.address);
}
