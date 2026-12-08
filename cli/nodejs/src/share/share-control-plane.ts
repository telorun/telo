import { parseProblem, sharesOrigin, type Problem } from "@telorun/deploy-protocol";
import type { RunnerCapabilities, SharesFeature } from "@telorun/runner-protocol";

import type { DiscoveredHost } from "../deploy/control-plane-client.js";
import { discoverWithTrust, type DeployAccess } from "../deploy/control-plane-connection.js";
import { oauthAuthorization, type OAuthAuthorization } from "../deploy/control-plane-oauth.js";
import { openRequest, readBody, WireUnreachable, type WireAnswer } from "../deploy/control-plane-wire.js";
import { DeployError } from "../deploy/deploy-error.js";
import { controlPlaneIdentityProblem, sameResource } from "../sign-in/runner-identity.js";
import { ShareRefusal } from "./share-refusal.js";

/** Far past any answer of the runner protocol's shares. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

/** A control plane that serves shares, as far as asking it needs no credential. */
export interface ReachedControlPlane {
  /** Normalized. */
  readonly address: string;
  readonly host: DiscoveredHost;
  /** The runner protocol's `/v1` base, ending in `/v1/`. */
  readonly runner: string;
  readonly oauth: OAuthAuthorization;
  readonly shares: SharesFeature;
}

const unrecognized = (address: string, why: string): ShareRefusal =>
  new ShareRefusal("ERR_SHARE_CONTROL_PLANE_UNRECOGNIZED", `${address} is no control plane this telo recognizes: ${why}. Nothing was sent to it.`);

/**
 * Discovers the control plane at `address` with the deploy protocol's trust (a pinned authority, no
 * redirect followed), then reads the runner protocol's capabilities and identity at the `runner` it
 * names. Everything here is asked without a credential, and a token is requested only after it all
 * agrees: the identity names the control plane's address, accepts the issuer its `oauth` way names
 * and signs with ES256.
 */
export async function reachControlPlane(address: string, access: DeployAccess, signal?: AbortSignal): Promise<ReachedControlPlane> {
  let host: DiscoveredHost;
  try {
    host = await discoverWithTrust(address, undefined, access.env, signal);
  } catch (error) {
    if (!(error instanceof DeployError)) throw error;
    if (error.code === "ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED" || error.code === "ERR_DEPLOY_CONTROL_PLANE_MISMATCH") {
      throw new ShareRefusal("ERR_SHARE_CONTROL_PLANE_UNRECOGNIZED", error.message);
    }
    throw new ShareRefusal(error.code, error.message);
  }
  const runner = host.discovery.runner;
  if (runner === undefined) throw new ShareRefusal("ERR_SHARE_CONTROL_PLANE_UNSUPPORTED", `${host.address} serves no runner protocol, so it offers no shares`);
  if (typeof runner !== "string" || !runner.endsWith("/v1/") || !sharesOrigin(host.address, runner)) {
    throw unrecognized(host.address, `its runner protocol is at ${String(runner)}, off the address's origin or not a base ending in /v1/`);
  }
  const capabilities = await readCapabilities(host, runner);
  if (!capabilities.features?.shares) throw new ShareRefusal("ERR_SHARE_CONTROL_PLANE_UNSUPPORTED", `${host.address} offers no shares`);
  const oauth = host.discovery.authorization.map(oauthAuthorization).find((entry) => entry !== undefined);
  if (oauth === undefined) {
    throw new ShareRefusal("ERR_SHARE_CONTROL_PLANE_UNSUPPORTED", `${host.address} offers no account sign-in to share with`);
  }
  if (!sameResource(oauth.resource, host.address)) {
    throw unrecognized(host.address, `its sign-in is for ${oauth.resource}, not itself`);
  }
  const problem = controlPlaneIdentityProblem(host.address, capabilities.identity, oauth.issuer);
  if (problem !== undefined) throw unrecognized(host.address, problem);
  return { address: host.address, host, runner, oauth, shares: capabilities.features.shares };
}

async function readCapabilities(host: DiscoveredHost, runner: string): Promise<RunnerCapabilities> {
  const url = `${runner}capabilities`;
  const answer = await exchange(host, "GET", url, { accept: "application/json" });
  if (answer.status !== 200) throw await refusalOf(host.address, url, answer);
  try {
    return JSON.parse(answer.text) as RunnerCapabilities;
  } catch {
    throw unrecognized(host.address, `${url} answered no JSON`);
  }
}

export interface Answer {
  readonly status: number;
  readonly text: string;
  header(name: string): string | null;
}

/** One request to the control plane over the deploy wire: its pinned trust, no redirect followed. */
export async function exchange(host: DiscoveredHost, method: string, url: string, headers: Record<string, string>, body?: unknown, signal?: AbortSignal): Promise<Answer> {
  let wire: WireAnswer;
  let text: string;
  try {
    wire = await openRequest({
      method,
      url,
      headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: Buffer.from(JSON.stringify(body)) }),
      ...(host.ca !== undefined ? { ca: host.ca } : {}),
      ...(signal ? { signal } : {}),
    });
    text = (await readBody(wire, MAX_ANSWER_BYTES)).toString("utf8");
  } catch (error) {
    if (error instanceof WireUnreachable) throw new ShareRefusal(undefined, `could not reach ${url}: ${error.message}`);
    throw error;
  }
  return { status: wire.status, text, header: (name) => wire.header(name) };
}

/** The control plane's own words for a refusal: its Problem's `code` and `detail` (or `title`). */
export async function refusalOf(address: string, url: string, answer: Answer): Promise<ShareRefusal> {
  if (answer.status >= 300 && answer.status < 400) {
    return unrecognized(address, `${url} answered a redirect to ${answer.header("location") ?? "nowhere"}, which is never followed`);
  }
  const problem: (Problem & Readonly<Record<string, unknown>>) | null = parseProblem({ status: answer.status, contentType: answer.header("content-type"), body: answer.text });
  if (problem !== null) return new ShareRefusal(problem.code, problem.detail ?? problem.title ?? problem.code);
  return new ShareRefusal(undefined, `${url} answered ${answer.status}`);
}
