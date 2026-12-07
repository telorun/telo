import { InvalidAddressError, normalizeAddress } from "@telorun/deploy-protocol";

import { EXIT_REFUSED } from "../exit-status.js";
import type { DeployCredentialsDocument } from "../deploy/deploy-credentials-file.js";
import { ShareRefusal } from "./share-refusal.js";

/** The public control plane for trying Telo, which `--share` and `telo shares` use when nothing names one and no non-loopback account sign-in does. */
export const DEFAULT_SHARE_CONTROL_PLANE = "https://cp.telo.run";

/** The one variable that names the control plane to share through; read by the share paths only. */
export const SHARE_CONTROL_PLANE_ENV = "TELO_SHARE_CONTROL_PLANE";

/** The retired variable: sharing refuses while it is set. */
export const REMOVED_RUNNER_URL_ENV = "TELO_RUNNER_URL";

export interface ShareControlPlaneChoice {
  /** Normalized as deploy normalizes an address. */
  address: string;
  source: "flag" | "environment" | "sign-in" | "default";
}

export interface ShareControlPlaneSelection {
  /** The flag's value, with the spelling of the flag that carried it. */
  flag: string | undefined;
  flagName: "--share-control-plane" | "--control-plane";
  env: NodeJS.ProcessEnv;
  /** The control planes this machine holds an account sign-in to, as the file names them. */
  accountAddresses: readonly string[];
}

/** The control planes an OAuth grant in `deploy-credentials.json` reaches; deploy tokens are not account sign-ins. */
export function accountAddressesOf(document: DeployCredentialsDocument): string[] {
  return Object.values(document.grants).flatMap((grant) => Object.keys(grant.resources));
}

/** Refuses a `TELO_RUNNER_URL` that is set: it names a runner, which sharing no longer takes. */
export function refuseRemovedRunnerEnv(env: NodeJS.ProcessEnv, flagName: ShareControlPlaneSelection["flagName"]): void {
  if (env[REMOVED_RUNNER_URL_ENV] === undefined || env[REMOVED_RUNNER_URL_ENV] === "") return;
  throw new ShareRefusal(
    undefined,
    `${REMOVED_RUNNER_URL_ENV} was removed: sharing goes through a control plane; name it with ${SHARE_CONTROL_PLANE_ENV} or ${flagName} <address>`,
    [],
    EXIT_REFUSED,
  );
}

/**
 * The control plane a share path acts on: the flag, else `TELO_SHARE_CONTROL_PLANE`, else the only
 * control plane this machine holds an account sign-in to whose address is not loopback (a local
 * development stack is no place to share through), else the public one. More than one
 * candidate and nothing named is `ERR_SHARE_CONTROL_PLANE_AMBIGUOUS`.
 */
export function selectShareControlPlane(selection: ShareControlPlaneSelection): ShareControlPlaneChoice {
  const flag = selection.flag?.trim();
  if (flag) return { address: addressOf(flag, selection.flagName), source: "flag" };
  const named = selection.env[SHARE_CONTROL_PLANE_ENV]?.trim();
  if (named) return { address: addressOf(named, SHARE_CONTROL_PLANE_ENV), source: "environment" };
  const candidates = [
    ...new Set(selection.accountAddresses.map((address) => addressOf(address, "deploy-credentials.json"))),
  ].filter((address) => !isLoopbackAddress(address));
  if (candidates.length === 1) return { address: candidates[0]!, source: "sign-in" };
  if (candidates.length > 1) {
    throw new ShareRefusal(
      "ERR_SHARE_CONTROL_PLANE_AMBIGUOUS",
      `this machine is signed in to more than one control plane (${candidates.join(", ")}); name the one to share through with ${selection.flagName} <address> or ${SHARE_CONTROL_PLANE_ENV}`,
    );
  }
  return { address: DEFAULT_SHARE_CONTROL_PLANE, source: "default" };
}

/** `localhost`, `*.localhost`, `127.0.0.0/8` and `[::1]`: this computer's own. */
function isLoopbackAddress(address: string): boolean {
  const host = new URL(address).hostname;
  return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host);
}

function addressOf(value: string, from: string): string {
  try {
    return normalizeAddress(value);
  } catch (error) {
    if (!(error instanceof InvalidAddressError)) throw error;
    throw new ShareRefusal(undefined, `${from} names '${value}', which is no control plane's address: ${error.message}`);
  }
}
