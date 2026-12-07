import { isTauri } from "@tauri-apps/api/core";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import type { WorkspaceIdentity } from "../run/workspace-session";
import { runtimeConfigForThisPage } from "../runtime-config";
import { SESSION_KEYS } from "../storage-keys";
import type { ControlPlane } from "./discovery";
import { authorizationAnswerOf, findPageControlPlane, signInCodeOf } from "./page-control-plane";
import { ControlPlaneSignIn, type PendingSignIn } from "./sign-in";
import { indexedDbSignInStore, type SignInStore } from "./sign-in-store";
import { useDesktopControlPlanes, type DesktopControlPlanes } from "./use-desktop-control-planes";
import { controlPlaneWorkspaceIdentity } from "./workspace-identity";

/** The browser build's control plane and the page's sign-in to it. */
export type PageControlPlaneState =
  | { status: "loading" }
  /** No page control plane: the desktop build (whose are `desktop`), or a page served by none. */
  | { status: "none" }
  /** `/config.json` names one Studio cannot use. */
  | { status: "failed"; message: string }
  | {
      status: "ready";
      controlPlane: ControlPlane;
      signedIn: boolean;
      /** Signing in is under way (a sign-in code is redeemed, or a code exchanged). */
      busy: boolean;
      /** Why the last sign-in or sign-out did not complete. */
      problem: string | null;
    };

export interface PageControlPlane {
  state: PageControlPlaneState;
  /** The sign-in as runner sessions use it; null while signed out. */
  identity: WorkspaceIdentity | null;
  signIn(): void;
  signOut(): void;
  /** The desktop shell's control planes; null on the browser build. */
  desktop: DesktopControlPlanes | null;
}

const Context = createContext<PageControlPlane>({
  state: { status: "none" },
  identity: null,
  signIn: () => undefined,
  signOut: () => undefined,
  desktop: null,
});

export function usePageControlPlane(): PageControlPlane {
  return useContext(Context);
}

function sessionPending(): { read(): PendingSignIn | null; write(value: PendingSignIn | null): void } {
  return {
    read() {
      const text = sessionStorage.getItem(SESSION_KEYS.controlPlaneSignIn);
      if (!text) return null;
      try {
        return JSON.parse(text) as PendingSignIn;
      } catch {
        return null;
      }
    },
    write(value) {
      if (value === null) sessionStorage.removeItem(SESSION_KEYS.controlPlaneSignIn);
      else sessionStorage.setItem(SESSION_KEYS.controlPlaneSignIn, JSON.stringify(value));
    },
  };
}

/** Takes what an address hands over out of it at once, so a reload or a
 *  shared link never carries it again. */
function takeFromAddress(): { signInCode: string | null; answer: URLSearchParams | null } {
  const code = signInCodeOf(window.location.hash);
  const answer = authorizationAnswerOf(window.location.search);
  if (code || answer) {
    const search = answer ? answer.rest : window.location.search;
    const hash = code ? code.rest : window.location.hash;
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${search}${hash}`);
  }
  return { signInCode: code?.code ?? null, answer: answer?.answer ?? null };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Finds the page's control plane once, completes a sign-in the address hands
 * back (an authorization's answer, or a sign-in code in the fragment), and
 * holds the sign-in for the top bar and the editor's runner sessions. On the
 * desktop build the control planes are the shell's list instead.
 */
export function ControlPlaneProvider({ children }: { children: ReactNode }) {
  const [desktopBuild] = useState(() => isTauri());
  const desktop = useDesktopControlPlanes(desktopBuild);
  const [state, setState] = useState<PageControlPlaneState>({ status: "loading" });
  const [signIn, setSignIn] = useState<ControlPlaneSignIn | null>(null);
  const [store] = useState<SignInStore>(() => indexedDbSignInStore());

  useEffect(() => {
    let live = true;
    const desktop = isTauri();
    const handedOver = desktop ? { signInCode: null, answer: null } : takeFromAddress();
    void (async () => {
      let controlPlane: ControlPlane | null;
      try {
        const config = await runtimeConfigForThisPage(desktop);
        controlPlane = desktop
          ? null
          : await findPageControlPlane({
              config,
              origin: window.location.origin,
              fetch: globalThis.fetch.bind(globalThis),
              ...(import.meta.env.DEV ? { developmentUrl: import.meta.env.VITE_TELO_CONTROL_PLANE_URL } : {}),
            });
      } catch (err) {
        if (live) setState({ status: "failed", message: message(err) });
        return;
      }
      if (!live) return;
      if (!controlPlane) {
        setState({ status: "none" });
        return;
      }
      const held = new ControlPlaneSignIn(controlPlane, store, {
        fetch: globalThis.fetch.bind(globalThis),
        now: Date.now,
        origin: window.location.origin,
        navigate: (url) => window.location.assign(url),
        pending: sessionPending(),
      });
      setSignIn(held);
      const ready = async (problem: string | null, busy = false) => {
        const signedIn = await held.isSignedIn();
        if (live) setState({ status: "ready", controlPlane: controlPlane!, signedIn, busy, problem });
      };
      held.subscribe(() => {
        void held.isSignedIn().then(
          (now) => {
            if (live) setState((prev) => (prev.status === "ready" ? { ...prev, signedIn: now } : prev));
          },
          (err: unknown) => {
            if (live) setState({ status: "failed", message: message(err) });
          },
        );
      });
      let problem: string | null = null;
      try {
        if (handedOver.answer) {
          await ready(null, true);
          await held.completeRedirect(handedOver.answer);
        } else if (handedOver.signInCode && !(await held.isSignedIn())) {
          await ready(null, true);
          await held.redeemSignInCode(handedOver.signInCode);
        }
      } catch (err) {
        problem = message(err);
      }
      await ready(problem).catch((err: unknown) => {
        if (live) setState({ status: "failed", message: message(err) });
      });
    })();
    return () => {
      live = false;
    };
  }, [store]);

  const signedIn = state.status === "ready" && state.signedIn;
  const identity = useMemo(
    () => (signIn && signedIn ? controlPlaneWorkspaceIdentity(signIn, store) : null),
    [signIn, signedIn, store],
  );

  const report = useCallback((err: unknown) => {
    setState((prev) => (prev.status === "ready" ? { ...prev, busy: false, problem: message(err) } : prev));
  }, []);
  const startSignIn = useCallback(() => {
    if (!signIn) return;
    setState((prev) => (prev.status === "ready" ? { ...prev, busy: true, problem: null } : prev));
    signIn.begin().catch(report);
  }, [signIn, report]);
  const signOut = useCallback(() => {
    if (!signIn) return;
    signIn.signOut().catch(report);
  }, [signIn, report]);

  const value = useMemo<PageControlPlane>(
    () => ({ state, identity, signIn: startSignIn, signOut, desktop }),
    [state, identity, startSignIn, signOut, desktop],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
