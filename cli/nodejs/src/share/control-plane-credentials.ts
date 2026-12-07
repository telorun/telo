import type { RunnerCredentialAnswer, RunnerCredentialRequest } from "@telorun/share-tunnel";

import type { DeployAccess } from "../deploy/control-plane-connection.js";
import { storedOAuthToken } from "../deploy/control-plane-oauth.js";
import { DeployError } from "../deploy/deploy-error.js";
import type { ReachedControlPlane } from "./share-control-plane.js";

/** The CLI's answer: the port's, a sign-in-required one also saying why when the reason is more than "no sign-in". */
export type SignInCredentialAnswer =
  | Exclude<RunnerCredentialAnswer, { outcome: "sign-in-required" }>
  | (Extract<RunnerCredentialAnswer, { outcome: "sign-in-required" }> & { message?: string });

export interface SignInCredentialProvider {
  credential(request: RunnerCredentialRequest): Promise<SignInCredentialAnswer>;
}

/** The command a person runs to sign in to the control plane at `address`. */
export const signInCommand = (address: string): string => `telo auth login ${address}`;

/**
 * Where a share's credential comes from: the account sign-in of the control plane's `oauth` way — the
 * one `credentials.json` keeps when it covers the issuer, client and resource, else the grant
 * `deploy-credentials.json` keeps for it, refreshed under its lock. Never a deploy token, which holds
 * no account.
 */
export function controlPlaneCredentials(controlPlane: ReachedControlPlane, access: DeployAccess): SignInCredentialProvider {
  const { address, host, oauth } = controlPlane;
  return {
    async credential(request): Promise<SignInCredentialAnswer> {
      const signInRequired = (message?: string): SignInCredentialAnswer => ({
        outcome: "sign-in-required",
        resource: oauth.resource,
        command: signInCommand(address),
        ...(message === undefined ? {} : { message }),
      });
      let token;
      try {
        token = await storedOAuthToken(host, oauth, access, request.signal, request.minLifetimeMs);
      } catch (error) {
        request.signal.throwIfAborted();
        if (error instanceof DeployError && error.code === "ERR_DEPLOY_NOT_SIGNED_IN" && error.details?.unavailable !== true) return signInRequired(error.message);
        return { outcome: "unavailable", message: error instanceof Error ? error.message : String(error) };
      }
      if (token === undefined) return signInRequired();
      if (token.tokenType.toLowerCase() !== "dpop") {
        return { outcome: "unavailable", message: `${oauth.issuer} issued a ${token.tokenType} token, not one bound to telo's key` };
      }
      return {
        outcome: "credential",
        credential: {
          accessToken: token.accessToken,
          expiresAt: token.expiresAt,
          proof: async (proof) => token.proof(proof)!,
        },
      };
    },
  };
}
