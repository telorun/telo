import { useMemo, useRef } from "react";

import { addressedSessionControlPlane, type SessionControlPlane } from "../run/session-control-plane";
import { bindingKey, type ControlPlaneBinding } from "../run/workspace-session-entry";
import type { PageControlPlane } from "./context";
import { THIS_COMPUTER } from "./local-stack";

/** One control plane a workspace can run on, as **Run on** offers it. */
export interface WorkspaceControlPlane {
  key: string;
  binding: ControlPlaneBinding;
  /** Its name: This computer, the shell's title, or its discovery `name`. */
  name: string;
  /** The local stack, which signs itself in. */
  local: boolean;
  /** Whether someone is signed in there; undefined while that is being found. */
  signedIn: boolean | undefined;
  /** How a session reaches it; null while its sign-in is being found. */
  session: SessionControlPlane | null;
  /** The address, as an account menu shows it. */
  address: string | null;
  /** A sign-in under way, and why the last one did not complete. */
  busy: boolean;
  problem: string | null;
  signIn?: () => void;
  signOut?: () => void;
  /** Takes it off the desktop shell's list. */
  remove?: () => void;
}

export interface WorkspaceControlPlanes {
  /** What **Run on** lists besides Edit only. */
  options: WorkspaceControlPlane[];
  /** The one `binding` names; an address the desktop no longer lists is
   *  offered for signing in again. Null for no binding. */
  bound: WorkspaceControlPlane | null;
}

/**
 * The control planes this build offers a workspace: on the desktop This
 * computer and every other entry of the shell's list, on the web the page's.
 * Each one's session way is the same object for as long as its sign-in is,
 * since a new one rebinds — and suspends — the workspace's session.
 */
export function useWorkspaceControlPlanes(
  page: PageControlPlane,
  binding: ControlPlaneBinding | null,
  beforeSignOut: (key: string) => Promise<void> = async () => undefined,
): WorkspaceControlPlanes {
  // Signing out revokes the credentials a session suspends with, so it goes first.
  const beforeRef = useRef(beforeSignOut);
  beforeRef.current = beforeSignOut;
  const signingOut = (key: string, out: () => void) => () => void beforeRef.current(key).then(out);
  const cache = useRef(new Map<string, { signature: unknown[]; value: SessionControlPlane }>());
  const { desktop, state, identity, signIn, signOut } = page;
  const options = useMemo(() => {
    const held = (key: string, signature: unknown[], make: () => SessionControlPlane): SessionControlPlane => {
      const known = cache.current.get(key);
      if (known && known.signature.length === signature.length && known.signature.every((part, i) => part === signature[i])) {
        return known.value;
      }
      const value = make();
      cache.current.set(key, { signature, value });
      return value;
    };
    const found: WorkspaceControlPlane[] = [];
    if (desktop) {
      found.push({
        key: "local",
        binding: { local: true },
        name: THIS_COMPUTER,
        local: true,
        signedIn: true,
        session: desktop.local,
        address: desktop.localAddress,
        busy: false,
        problem: null,
      });
      for (const entry of desktop.entries) {
        if (entry.address === desktop.localAddress) continue;
        const { address, title } = entry;
        const session =
          entry.status === "discovering"
            ? // Read again on every change of the list: the session way it had stays, so nothing rebinds.
              (cache.current.get(address)?.value ?? null)
            : entry.status === "ready"
              ? held(address, [title, entry.identity], () => addressedSessionControlPlane(address, title, entry.identity))
              : entry.status === "failed"
                ? held(address, [title, entry.message], () => unreachable(address, title, entry.message))
                : held(address, [title, null], () => addressedSessionControlPlane(address, title, null));
        found.push({
          key: address,
          binding: { address },
          name: title,
          local: false,
          signedIn: entry.signedIn,
          session,
          address,
          busy: false,
          problem: entry.status === "failed" ? entry.message : null,
          ...(entry.signedIn ? { signOut: signingOut(address, () => desktop.signOut(address)) } : { signIn: () => desktop.add(address) }),
          remove: signingOut(address, () => desktop.remove(address)),
        });
      }
    } else if (state.status === "ready") {
      const { address, name } = state.controlPlane;
      found.push({
        key: address,
        binding: { address },
        name,
        local: false,
        signedIn: state.signedIn,
        session: held(address, [name, identity], () => addressedSessionControlPlane(address, name, identity)),
        address,
        busy: state.busy,
        problem: state.problem,
        ...(state.signedIn ? { signOut: signingOut(address, signOut) } : { signIn }),
      });
    }
    return found;
  }, [desktop, state, identity, signIn, signOut]);

  const key = binding ? bindingKey(binding) : null;
  const bound = useMemo<WorkspaceControlPlane | null>(() => {
    if (!binding || key === null) return null;
    const listed = options.find((option) => option.key === key);
    if (listed || !desktop || "local" in binding) return listed ?? null;
    // An address the desktop no longer lists: offered for signing in again.
    const address = binding.address;
    const cached = cache.current.get(`unlisted:${address}`)?.value;
    const session = cached ?? addressedSessionControlPlane(address, address, null);
    if (!cached) cache.current.set(`unlisted:${address}`, { signature: [], value: session });
    return {
      key: address,
      binding,
      name: address,
      local: false,
      signedIn: false,
      session,
      address,
      busy: false,
      problem: null,
      signIn: () => desktop.add(address),
    };
  }, [binding, key, options, desktop]);

  return { options, bound };
}

/** A listed control plane signed in to but not reachable: a session says why. */
function unreachable(address: string, name: string, message: string): SessionControlPlane {
  return {
    key: address,
    name,
    connect: async () => {
      throw new Error(message);
    },
  };
}
