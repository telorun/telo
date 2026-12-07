import type { startShareTunnel } from "@telorun/share-tunnel";

import { defaultDeployAccess, type DeployAccess } from "../deploy/control-plane-connection.js";
import { RunnerSignIn } from "../sign-in/runner-sign-in.js";
import { controlPlaneCredentials, type SignInCredentialProvider } from "./control-plane-credentials.js";
import type { ReachedControlPlane } from "./share-control-plane.js";

export type StartShareTunnel = typeof startShareTunnel;

/**
 * What the CLI's commands are handed rather than choose: the composition root
 * (`cli.ts`) is the one place the credential provider is picked, and the
 * run and shares commands only ever ask it.
 */
export interface CliServices {
  /** The Telo Cloud sign-in the `telo auth` commands drive. */
  signIn: RunnerSignIn;
  /** What this machine keeps for control planes: the environment, `deploy-credentials.json`, the sign-in. */
  access: DeployAccess;
  /** Where a control plane's account credential comes from: its sign-in, unless a test replaces it. */
  credentialsFor: (controlPlane: ReachedControlPlane) => SignInCredentialProvider;
  /** Loads what opens a share's tunnel, only once a share is taken, so a run
   *  without `--share` loads no WebSocket stack; replaced in tests. */
  loadTunnel: () => Promise<StartShareTunnel>;
}

export function defaultCliServices(env: NodeJS.ProcessEnv = process.env): CliServices {
  const signIn = new RunnerSignIn({ env });
  const access = defaultDeployAccess(env, signIn);
  return {
    signIn,
    access,
    credentialsFor: (controlPlane) => controlPlaneCredentials(controlPlane, access),
    loadTunnel: async () => (await import("@telorun/share-tunnel")).startShareTunnel,
  };
}
