import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { localCliRunnerStatus } from "../run/adapters/local-cli/supervisor";
import type { SessionControlPlane } from "../run/session-control-plane";
import type { WorkspaceIdentity } from "../run/workspace-session";
import { nativeTransport, type ControlPlaneTransport } from "./control-plane-transport";
import { indexedDbDesktopKeyStore, type DesktopKeyStore } from "./desktop-key-store";
import {
  CONTROL_PLANES_CHANGED,
  desktopControlPlaneIdentity,
  desktopShell,
  type ControlPlanesChanged,
  type ShellControlPlane,
} from "./desktop-control-planes";
import { discover, type ControlPlane } from "./discovery";
import { localSessionControlPlane } from "./local-stack";
import { shellTransport } from "./shell-transport";

/** One control plane of the desktop shell's list, as the editor sees it. */
export type DesktopControlPlane = ShellControlPlane &
  (
    | { status: "signed-out" }
    /** Signed in; its discovery is being read. */
    | { status: "discovering" }
    /** `transport` carries its requests: the shell's when it is pinned to a private CA. */
    | { status: "ready"; controlPlane: ControlPlane; identity: WorkspaceIdentity; transport: ControlPlaneTransport }
    | { status: "failed"; message: string }
  );

export interface DesktopControlPlanes {
  entries: DesktopControlPlane[];
  /** The address the local stack answers on while it is up: its entry is
   *  This computer, never listed as one of the others. */
  localAddress: string | null;
  /** This computer, as a workspace's session reaches it. */
  local: SessionControlPlane;
  /** Why the list could not be read, or the last action failed. */
  problem: string | null;
  /** Opens the shell's Add window, `address` filled in: a new server, or
   *  signing in again to a listed one. */
  add(address?: string): void;
  signOut(address: string): void;
  remove(address: string): void;
  removeLocalData(): Promise<void>;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** How a listed control plane's requests travel: through the shell, verified
 *  against its pinned private CA alone, or directly. */
function transportOf(entry: Pick<ShellControlPlane, "address" | "ca">): ControlPlaneTransport {
  return entry.ca === null ? nativeTransport : shellTransport(entry.address);
}

/**
 * The desktop build's control planes: the shell's list, each signed-in one
 * discovered by the webview over its transport and given an identity
 * whose tokens the shell refreshes with the webview's proofs. Read again
 * whenever the shell or the Add window says the list changed. `enabled` is
 * false on the browser build, where this holds nothing.
 */
export function useDesktopControlPlanes(enabled: boolean): DesktopControlPlanes | null {
  const [keys] = useState<DesktopKeyStore>(() => indexedDbDesktopKeyStore());
  const [local] = useState<SessionControlPlane>(() => localSessionControlPlane(keys));
  const [entries, setEntries] = useState<DesktopControlPlane[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [localAddress, setLocalAddress] = useState<string | null>(null);
  // One identity per sign-in, so a session is rebound only when the sign-in changes.
  const identities = useRef(new Map<string, WorkspaceIdentity>());
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++generation.current;
    let listed: ShellControlPlane[];
    let local: string | null;
    try {
      listed = await desktopShell.list();
      const status = await localCliRunnerStatus();
      local = status.state === "ready" ? (status.baseUrl ?? null) : null;
    } catch (err) {
      if (mine === generation.current) setProblem(message(err));
      return;
    }
    if (mine !== generation.current) return;
    setLocalAddress(local);
    for (const address of [...identities.current.keys()]) {
      if (!listed.some((entry) => entry.address === address && entry.signedIn)) identities.current.delete(address);
    }
    setEntries(listed.map((entry) => (entry.signedIn ? { ...entry, status: "discovering" } : { ...entry, status: "signed-out" })));
    await Promise.all(
      listed
        .filter((entry) => entry.signedIn)
        .map(async (entry) => {
          let next: DesktopControlPlane;
          const transport = transportOf(entry);
          try {
            const answer = await discover(entry.address, transport.fetch);
            if (answer.kind !== "control-plane") throw new Error("it no longer answers as a server Studio signs in to");
            let identity = identities.current.get(entry.address);
            if (!identity) {
              identity = desktopControlPlaneIdentity(entry.address, keys);
              identities.current.set(entry.address, identity);
            }
            next = { ...entry, status: "ready", controlPlane: { ...answer.controlPlane, name: entry.title }, identity, transport };
          } catch (err) {
            next = { ...entry, status: "failed", message: `${entry.title} could not be reached: ${message(err)}` };
          }
          if (mine === generation.current) {
            setEntries((prev) => prev.map((known) => (known.address === entry.address ? next : known)));
          }
        }),
    );
  }, [keys]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    let unlisten: (() => void) | null = null;
    let live = true;
    listen<ControlPlanesChanged | null>(CONTROL_PLANES_CHANGED, (event) => {
      // A fresh sign-in has a fresh key: its old identity's tokens are bound to the one before.
      const signedIn = event.payload?.signedIn;
      if (signedIn) identities.current.delete(signedIn);
      void refresh();
    }).then(
      (stop) => {
        if (live) unlisten = stop;
        else stop();
      },
      (err: unknown) => setProblem(`Studio cannot hear when its servers change: ${message(err)}`),
    );
    return () => {
      live = false;
      unlisten?.();
    };
  }, [enabled, refresh]);

  const act = useCallback(
    (action: () => Promise<void>) => {
      setProblem(null);
      action().then(
        () => refresh(),
        (err: unknown) => {
          setProblem(message(err));
          void refresh();
        },
      );
    },
    [refresh],
  );

  return useMemo<DesktopControlPlanes | null>(() => {
    if (!enabled) return null;
    return {
      entries,
      localAddress,
      local,
      problem,
      add: (address) => act(() => desktopShell.openAddWindow(address)),
      // The key goes once the shell has forgotten the sign-in, even when the control plane could not be told.
      signOut: (address) => act(() => desktopShell.signOut(address).finally(() => keys.forget(address))),
      remove: (address) => act(() => desktopShell.remove(address).finally(() => keys.forget(address))),
      removeLocalData: () => desktopShell.removeLocalData(),
    };
  }, [enabled, entries, localAddress, local, problem, act, keys]);
}
