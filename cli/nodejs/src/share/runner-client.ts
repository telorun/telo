import type { CreateShareRequest, Share, ShareList } from "@telorun/runner-protocol";

import { exchange, refusalOf, type ReachedControlPlane } from "./share-control-plane.js";
import type { SignInCredentialProvider } from "./control-plane-credentials.js";
import { ShareRefusal } from "./share-refusal.js";

/** The least lifetime a token must still have when a request is signed. */
const MIN_TOKEN_LIFETIME_MS = 30_000;

export interface ShareClientOptions {
  controlPlane: ReachedControlPlane;
  credentials: SignInCredentialProvider;
}

export async function createShare(options: ShareClientOptions, request: CreateShareRequest): Promise<Share> {
  return (await authorized(options, "POST", "v1/shares", request)) as Share;
}

export async function listShares(options: ShareClientOptions): Promise<ShareList> {
  return (await authorized(options, "GET", "v1/shares")) as ShareList;
}

export async function deleteShare(options: ShareClientOptions, id: string): Promise<void> {
  await authorized(options, "DELETE", `v1/shares/${encodeURIComponent(id)}`);
}

/** One request with a fresh DPoP proof, `htu` the URL it is sent to, sent again once with the nonce a `use_dpop_nonce` names. */
async function authorized(options: ShareClientOptions, method: string, path: string, body?: unknown): Promise<unknown> {
  const { controlPlane, credentials } = options;
  const url = `${controlPlane.runner}${path}`;
  const answer = await credentials.credential({
    resource: controlPlane.oauth.resource,
    minLifetimeMs: MIN_TOKEN_LIFETIME_MS,
    signal: new AbortController().signal,
  });
  if (answer.outcome === "sign-in-required") {
    throw new ShareRefusal(
      "ERR_SHARE_SIGN_IN_REQUIRED",
      `sharing through ${controlPlane.address} needs an account sign-in there`,
      [...(answer.message === undefined ? [] : [answer.message]), `run: ${answer.command}`],
    );
  }
  if (answer.outcome === "unavailable") throw new ShareRefusal(undefined, answer.message);
  const { credential } = answer;
  let nonce: string | undefined;
  for (let attempt = 1; ; attempt++) {
    const proof = await credential.proof({ htm: method, htu: url, ...(nonce === undefined ? {} : { nonce }) });
    const response = await exchange(
      controlPlane.host,
      method,
      url,
      { accept: "application/json", authorization: `DPoP ${credential.accessToken}`, dpop: proof },
      body,
    );
    const offered = response.header("dpop-nonce");
    if (response.status === 401 && offered !== null && attempt === 1) {
      nonce = offered;
      continue;
    }
    if (response.status < 200 || response.status >= 300) throw await refusalOf(controlPlane.address, url, response);
    if (response.status === 204 || response.text === "") return undefined;
    try {
      return JSON.parse(response.text);
    } catch {
      throw new ShareRefusal(undefined, `${url} answered ${response.status} with a body that is not JSON`);
    }
  }
}
