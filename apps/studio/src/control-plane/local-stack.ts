import { emit } from "@tauri-apps/api/event";

import { probeCli, startLocalCliRunner } from "../run/adapters/local-cli/supervisor";
import { connectRunnerAt } from "../run/adapters/http-runner/factory";
import { RunnerTokenSource } from "../run/runner-token";
import type { SessionControlPlane } from "../run/session-control-plane";
import { shellTokenHolder } from "../run/shell-token-holder";
import type { WorkspaceIdentity } from "../run/workspace-session";
import type { DesktopKeyStore } from "./desktop-key-store";
import {
  CONTROL_PLANES_CHANGED,
  desktopControlPlaneIdentity,
  desktopShell,
  type ControlPlanesChanged,
} from "./desktop-control-planes";

/** What the local stack is called wherever Studio names it. */
export const THIS_COMPUTER = "This computer";

/** The binding key of the local stack. */
export const LOCAL_BINDING_KEY = "local";

/**
 * The local stack — the `telo-studio-server` the desktop shell starts — as a
 * workspace's control plane. Its address is the one the stack announces, which
 * may move off 7600, so it is asked of the shell each time: connecting starts
 * the stack when it is not up, and signs in to it with the code it announced
 * when no sign-in is kept.
 */
export function localSessionControlPlane(keys: DesktopKeyStore): SessionControlPlane {
  return {
    key: LOCAL_BINDING_KEY,
    name: THIS_COMPUTER,
    connect: async () => {
      const address = await ensureLocalStack();
      const identity = await localStackIdentity(address, keys);
      return { connection: await connectRunnerAt(address), identity };
    },
  };
}

/** The local stack's address, started when it is not up. A start refused
 *  for good (another server holds its root) says how to free it. */
async function ensureLocalStack(): Promise<string> {
  try {
    return await startLocalCliRunner("");
  } catch (err) {
    const said = err instanceof Error ? err.message : String(err);
    const probe = await probeCli("");
    const remedy = probe.status === "unavailable" && probe.remediation ? ` ${probe.remediation}` : "";
    throw new Error(`${THIS_COMPUTER} could not start: ${said}${remedy}`, { cause: err });
  }
}

/** The local stack's sign-in, made with the code it announced when the shell
 *  keeps none yet. */
async function localStackIdentity(address: string, keys: DesktopKeyStore): Promise<WorkspaceIdentity> {
  const listed = (await desktopShell.list()).find((entry) => entry.address === address);
  if (!listed?.signedIn) await signInToLocalStack(address, keys);
  return desktopControlPlaneIdentity(address, keys);
}

/**
 * The local stack's sign-in, with no browser: a new key, and the shell's
 * token command, which buys an authorization code with the code the stack
 * announced and redeems it with the next proof. The key becomes the stack's
 * only once a token was answered, and every window hears of the sign-in.
 */
export async function signInToLocalStack(address: string, keys: DesktopKeyStore): Promise<void> {
  const candidate = await keys.candidate(address);
  const source = new RunnerTokenSource(
    shellTokenHolder("control_plane_token", (resource) => ({ address, resource })),
    async () => candidate,
  );
  await source.token(address);
  await keys.commit(address);
  await emit<ControlPlanesChanged>(CONTROL_PLANES_CHANGED, { signedIn: address });
}
