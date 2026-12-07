import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";

import { cloudProjectIdOf } from "../cloud/working-copy-adapter";
import { migrateRunnerStorage } from "../run/session-entry-migration";
import {
  defaultWorkspaceSessionEntry,
  loadWorkspaceSessionEntry,
  saveWorkspaceSessionEntry,
  sessionWorkspaceName,
  withControlPlane,
  withMode,
  type ControlPlaneBinding,
  type WorkspaceMode,
  type WorkspaceSessionEntry,
} from "../run/workspace-session-entry";

export interface WorkspaceBindingDefaults {
  /** False until the build's default control plane is known (the page's is
   *  found by discovery); nothing is read or written before. */
  ready: boolean;
  desktop: boolean;
  /** Where a workspace runs the first time it opens: This computer on the
   *  desktop, the page's control plane on the web; null for Edit only. */
  defaultBinding: ControlPlaneBinding | null;
  /** The page's control plane (web): the one address a web entry may name. */
  pageAddress: string | null;
}

export interface WorkspaceBindingState {
  /** The open workspace's entry; undefined until it has been read, so a
   *  switch never shows the previous workspace's binding for the new one. */
  entry: WorkspaceSessionEntry | undefined;
  /** Agent, Manual, or Edit only. */
  chooseMode(mode: WorkspaceMode): void;
  /** Run on: a control plane, or null for Edit only. */
  chooseControlPlane(binding: ControlPlaneBinding | null): void;
  /** The mode the next workspace to open takes. */
  openingModeRef: MutableRefObject<WorkspaceMode | null>;
  chooseResumeOnLoad(auto: boolean): void;
}

/** Whether the page's control plane is settled enough to bind a workspace: found, or known absent. A failed
 *  discovery is neither, so nothing stored is read or rewritten until it recovers. */
export function bindingKnown(desktop: boolean, page: "loading" | "none" | "failed" | "ready"): boolean {
  return desktop || page === "ready" || page === "none";
}

let migration: Promise<void> | null = null;
let migrationSettled = false;

/** Once per page load; a failure is reported and never holds a workspace back. */
function migratedOnce(ctx: Parameters<typeof migrateRunnerStorage>[0]): Promise<void> {
  migration ??= migrateRunnerStorage(ctx)
    .catch((err: unknown) => {
      console.error("telo studio:", err instanceof Error ? err.message : err);
    })
    .then(() => {
      migrationSettled = true;
    });
  return migration;
}

/**
 * The open workspace's mode and control plane, remembered per workspace root
 * in its session entry and held keyed by that root. A workspace with no entry
 * takes the build's default without asking; on the web build, an entry naming
 * an address the page does not offer takes it too.
 */
export function useWorkspaceBinding(rootDir: string | null, defaults: WorkspaceBindingDefaults): WorkspaceBindingState {
  const { ready, desktop, defaultBinding, pageAddress } = defaults;
  const defaultKey = defaultBinding ? ("local" in defaultBinding ? "local" : defaultBinding.address) : null;
  const [held, setHeld] = useState<{ root: string; entry: WorkspaceSessionEntry } | null>(null);
  const openingModeRef = useRef<WorkspaceMode | null>(null);
  const fallbackRef = useRef(defaultBinding);
  fallbackRef.current = defaultBinding;

  const write = useCallback((root: string, entry: WorkspaceSessionEntry) => {
    saveWorkspaceSessionEntry(root, entry);
    setHeld({ root, entry });
  }, []);

  useEffect(() => {
    if (!ready) return;
    let live = true;
    const apply = () => {
      if (!rootDir) {
        setHeld(null);
        return;
      }
      const fallback = fallbackRef.current;
      let entry =
        loadWorkspaceSessionEntry(rootDir, desktop) ??
        defaultWorkspaceSessionEntry(sessionWorkspaceName(cloudProjectIdOf(rootDir)), fallback);
      if (!desktop && entry.mode !== "device" && "address" in entry.controlPlane && entry.controlPlane.address !== pageAddress) {
        entry = withControlPlane(entry, fallback);
      }
      const opening = openingModeRef.current;
      openingModeRef.current = null;
      if (opening) entry = withMode(entry, opening, fallback);
      write(rootDir, entry);
    };
    if (migrationSettled) apply();
    else {
      void migratedOnce({
        storage: window.localStorage,
        desktop,
        pageAddress,
        defaultBinding: fallbackRef.current,
        deleteDatabase: (name) => {
          globalThis.indexedDB?.deleteDatabase(name);
        },
        forgetResumeSecret: (runner, workspace) => invoke<void>("forget_resume_secret", { runner, workspace }),
      }).then(() => {
        if (live) apply();
      });
    }
    return () => {
      live = false;
    };
  }, [rootDir, ready, desktop, pageAddress, defaultKey, write]);

  const current = rootDir !== null && held?.root === rootDir ? held.entry : undefined;
  // What is stored now: the session writes its id beside the held entry.
  const stored = useCallback(
    (root: string, entry: WorkspaceSessionEntry) => loadWorkspaceSessionEntry(root, desktop) ?? entry,
    [desktop],
  );

  const chooseMode = useCallback(
    (mode: WorkspaceMode) => {
      if (!rootDir || !current) return;
      write(rootDir, withMode(stored(rootDir, current), mode, fallbackRef.current));
    },
    [rootDir, current, stored, write],
  );

  const chooseControlPlane = useCallback(
    (binding: ControlPlaneBinding | null) => {
      if (!rootDir || !current) return;
      write(rootDir, withControlPlane(stored(rootDir, current), binding));
    },
    [rootDir, current, stored, write],
  );

  const chooseResumeOnLoad = useCallback(
    (auto: boolean) => {
      if (!rootDir || !current) return;
      const now = stored(rootDir, current);
      if (now.mode === "device") return;
      const next = { ...now };
      if (auto) delete next.resume;
      else next.resume = "manual";
      write(rootDir, next);
    },
    [rootDir, current, stored, write],
  );

  return { entry: current, chooseMode, chooseControlPlane, openingModeRef, chooseResumeOnLoad };
}
