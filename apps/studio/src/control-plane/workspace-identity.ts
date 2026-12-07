import type { DpopKey } from "../run/dpop-proof";
import { identityCredentials } from "../run/identity-credentials";
import type { RunnerCredentials } from "../run/runner-credentials";
import type { RunnerAccessToken } from "../run/runner-token";
import type { WorkspaceIdentity } from "../run/workspace-session";
import type { ControlPlaneSignIn } from "./sign-in";
import type { SignInStore } from "./sign-in-store";

/**
 * A control plane sign-in as runner sessions and deploys use it: the control
 * plane is the issuer, every audience — its address, a session's front — gets
 * credentials of its own with an access token asked for that audience alone,
 * and proofs are signed with the webview's key for that control plane.
 * Whoever holds the refresh token answers `token(resource)`: the page itself
 * on the browser build, the shell on the desktop.
 */
export function signInIdentity(options: {
  issuer: string;
  tokens: { token(resource: string): Promise<RunnerAccessToken> };
  key: () => Promise<DpopKey>;
}): WorkspaceIdentity {
  const byResource = new Map<string, RunnerCredentials>();
  const credentials = (resource: string): RunnerCredentials => {
    let held = byResource.get(resource);
    if (!held) {
      held = identityCredentials({ resource, tokens: options.tokens, key: options.key, at: credentials });
      byResource.set(resource, held);
    }
    return held;
  };
  return { issuer: options.issuer, credentials };
}

/** The browser build's sign-in, its refresh token kept in the page. */
export function controlPlaneWorkspaceIdentity(signIn: ControlPlaneSignIn, store: SignInStore): WorkspaceIdentity {
  return signInIdentity({
    issuer: signIn.controlPlane.oauth.issuer,
    tokens: { token: (resource) => signIn.token(resource) },
    key: () => store.key(signIn.address),
  });
}
