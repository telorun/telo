import { connectRunnerAt } from "./adapters/http-runner/factory";
import type { RunnerConnection } from "./types";
import type { WorkspaceIdentity } from "./workspace-session";

/** A control plane reached, and the sign-in its requests carry. */
export interface SessionReach {
  connection: RunnerConnection;
  identity: WorkspaceIdentity;
}

/** The control plane a workspace's session is held on, as the session reaches it. */
export interface SessionControlPlane {
  /** The binding's key: `local`, or the address. */
  key: string;
  /** Its name, as the user knows it. */
  name: string;
  /** Reaches it with its sign-in; null while no one is signed in there, when
   *  nothing is contacted. */
  connect: (() => Promise<SessionReach>) | null;
}

/** A control plane named by its address, with the sign-in the editor holds for it. */
export function addressedSessionControlPlane(
  address: string,
  name: string,
  identity: WorkspaceIdentity | null,
): SessionControlPlane {
  return {
    key: address,
    name,
    connect: identity ? async () => ({ connection: await connectRunnerAt(address), identity }) : null,
  };
}
