import { decodeToken, decodeTokens, normalizeAddress, TokenError, type IssuedToken } from "@telorun/deploy-protocol";
import type { BrowserOpener } from "../sign-in/authorization-flows.js";
import type { RunnerSignIn } from "../sign-in/runner-sign-in.js";
import { caFingerprintFromEnvironment, pinnedAuthority, pinnedFingerprint } from "./control-plane-authority.js";
import { ControlPlane, discover, type ControlPlaneCredential, type DiscoveredHost } from "./control-plane-client.js";
import { cliOAuthAuthorization, storedOAuthCredential } from "./control-plane-oauth.js";
import { openRequest, readBody, WireUnreachable } from "./control-plane-wire.js";
import { DeployCredentialsFile } from "./deploy-credentials-file.js";
import { DeployError } from "./deploy-error.js";

export const DEPLOY_TOKEN_ENV = "TELO_DEPLOY_TOKEN";
export const DEPLOY_ID_TOKEN_ENV = "TELO_DEPLOY_ID_TOKEN";

/** Where a control plane's credential may come from: the environment, then what this machine keeps. */
export interface DeployAccess {
  readonly env: NodeJS.ProcessEnv;
  /** `deploy-credentials.json`; null where this machine has no per-user directory. */
  readonly credentials: DeployCredentialsFile | null;
  /** The sign-in `credentials.json` keeps, which an `oauth` host may reuse. */
  readonly signIn: RunnerSignIn;
  readonly fetch?: typeof fetch;
  /** Opens an authorization page; the system browser when absent. */
  readonly openBrowser?: BrowserOpener;
}

/** The environment and what this machine keeps, `deploy-credentials.json` beside the sign-in's `credentials.json`. */
export function defaultDeployAccess(env: NodeJS.ProcessEnv, signIn: RunnerSignIn): DeployAccess {
  const directory = signIn.directory ?? null;
  return { env, signIn, credentials: directory === null ? null : new DeployCredentialsFile(directory) };
}

/** The deploy token `TELO_DEPLOY_TOKEN` holds for `address`, which is sent there and nowhere else. */
export function environmentToken(address: string, env: NodeJS.ProcessEnv): string | undefined {
  const text = env[DEPLOY_TOKEN_ENV];
  if (text === undefined || text.trim() === "") return undefined;
  let tokens;
  try {
    tokens = decodeTokens(text);
  } catch (error) {
    if (!(error instanceof TokenError)) throw error;
    throw new DeployError("ERR_DEPLOY_TOKEN_INVALID", `${DEPLOY_TOKEN_ENV} holds something that is no deploy token: ${error.message}.`);
  }
  return tokens.find(({ content }) => content.kind === "deploy" && content.address === address)?.token;
}

/** The addresses `TELO_DEPLOY_TOKEN` holds deploy tokens for. */
export function environmentAddresses(env: NodeJS.ProcessEnv): string[] {
  const text = env[DEPLOY_TOKEN_ENV];
  if (text === undefined || text.trim() === "") return [];
  try {
    return decodeTokens(text).filter(({ content }) => content.kind === "deploy").map(({ content }) => content.address);
  } catch (error) {
    if (!(error instanceof TokenError)) throw error;
    throw new DeployError("ERR_DEPLOY_TOKEN_INVALID", `${DEPLOY_TOKEN_ENV} holds something that is no deploy token: ${error.message}.`);
  }
}

export function bearerCredential(token: string, source: string, fromEnvironment: boolean): ControlPlaneCredential {
  return { source, fromEnvironment, headers: () => ({ authorization: `Bearer ${token}` }) };
}

/** What `address` is and the PEM root its requests trust, before any credential is chosen. */
export async function discoverWithTrust(address: string, credentialCa: string | undefined, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<DiscoveredHost> {
  const fingerprint = pinnedFingerprint(address, credentialCa, caFingerprintFromEnvironment(env));
  const ca = fingerprint === undefined ? undefined : await pinnedAuthority(address, fingerprint, signal);
  return discover(address, { ...(ca !== undefined ? { ca } : {}), ...(signal ? { signal } : {}) });
}

/**
 * The control plane at `address` with its credential: `TELO_DEPLOY_TOKEN`, then `TELO_DEPLOY_ID_TOKEN`
 * through the host's exchange, then the sign-in this machine keeps — a deploy token, or an OAuth
 * grant covering the host's resource. With none, `ERR_DEPLOY_NOT_SIGNED_IN`.
 */
export async function connectControlPlane(address: string, access: DeployAccess, signal?: AbortSignal): Promise<ControlPlane> {
  const normalized = normalizeAddress(address);
  const fromEnvironment = environmentToken(normalized, access.env);
  const stored = fromEnvironment === undefined ? await storedToken(normalized, access) : undefined;
  const token = fromEnvironment ?? stored;
  const host = await discoverWithTrust(normalized, token === undefined ? undefined : decodeToken(token).ca, access.env, signal);
  if (fromEnvironment !== undefined) return new ControlPlane(host, bearerCredential(fromEnvironment, `${DEPLOY_TOKEN_ENV}`, true));
  const idToken = access.env[DEPLOY_ID_TOKEN_ENV]?.trim();
  const audiences = idToken ? idTokenAudiences(idToken) : [];
  if (idToken && audiences.includes(host.address)) {
    const exchanged = await exchangeIdToken(host, idToken, signal);
    if (exchanged !== undefined) return new ControlPlane(host, bearerCredential(exchanged, `the token ${DEPLOY_ID_TOKEN_ENV} was exchanged for`, true));
  }
  if (stored !== undefined) return new ControlPlane(host, bearerCredential(stored, "the sign-in kept on this machine", false));
  const credential = await accountCredential(host, access, signal);
  if (credential) return new ControlPlane(host, credential);
  const withheld = idToken && !audiences.includes(host.address)
    ? ` ${DEPLOY_ID_TOKEN_ENV} is sent only to the address its audience names, ${audiences.length === 0 ? "and it names none" : audiences.join(", ")}.`
    : "";
  throw notSignedIn(host, withheld);
}

/**
 * The control plane at `address` as the account signed in there: for a request only a person may
 * send. `TELO_DEPLOY_TOKEN`, `TELO_DEPLOY_ID_TOKEN` and a kept deploy token are neither read nor sent.
 */
export async function connectWithAccount(address: string, ca: string | undefined, access: DeployAccess, signal?: AbortSignal): Promise<ControlPlane> {
  const host = await discoverWithTrust(normalizeAddress(address), ca, access.env, signal);
  const credential = await accountCredential(host, access, signal);
  if (credential) return new ControlPlane(host, credential);
  throw new DeployError("ERR_DEPLOY_NOT_SIGNED_IN", `Not signed in to ${host.address} with an account. Run \`telo auth login ${host.address}\`.`, { address: host.address });
}

/** The credential of the account signed in to the host by the CLI's `oauth` entry; `undefined` when none is. */
async function accountCredential(host: DiscoveredHost, access: DeployAccess, signal: AbortSignal | undefined): Promise<ControlPlaneCredential | undefined> {
  const oauth = cliOAuthAuthorization(host);
  return oauth && storedOAuthCredential(host, oauth, access, signal ?? new AbortController().signal);
}

/**
 * The addresses an identity token is for, read from its `aud` without verifying it: what the job asked
 * its issuer for. A host is sent the token only when it is one of them, so a marker naming another host
 * cannot collect a token it could replay where the job meant it to go.
 */
function idTokenAudiences(token: string): string[] {
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
  } catch {
    return [];
  }
  const aud = typeof claims === "object" && claims !== null ? (claims as { aud?: unknown }).aud : undefined;
  const named = typeof aud === "string" ? [aud] : Array.isArray(aud) ? aud.filter((one): one is string => typeof one === "string") : [];
  return named.flatMap((one) => {
    try {
      return [normalizeAddress(one)];
    } catch {
      return [];
    }
  });
}

/** The refusal naming the ways the host offers and the command that signs in. */
export function notSignedIn(host: DiscoveredHost, more = ""): DeployError {
  const ways = host.discovery.authorization.map((entry) => entry.type).filter((type) => typeof type === "string");
  return new DeployError(
    "ERR_DEPLOY_NOT_SIGNED_IN",
    `Not signed in to ${host.address}, which signs in by ${ways.length === 0 ? "nothing it names" : ways.join(", ")}. Run \`telo auth login ${host.address}\`, or set ${DEPLOY_TOKEN_ENV}.${more}`,
    { address: host.address, authorization: ways },
  );
}

async function storedToken(address: string, access: DeployAccess): Promise<string | undefined> {
  if (!access.credentials) return undefined;
  const signIn = (await access.credentials.read()).controlPlanes[address];
  if (!signIn) return undefined;
  if (signIn.expiresAt !== null && Date.parse(signIn.expiresAt) <= Date.now()) {
    throw new DeployError("ERR_DEPLOY_NOT_SIGNED_IN", `The sign-in to ${address} ended at ${signIn.expiresAt}. Run \`telo auth login ${address}\`.`, { address });
  }
  return signIn.token;
}

const exchanged = new Map<string, Promise<string | undefined>>();

/** `TELO_DEPLOY_ID_TOKEN` exchanged at the host's `id-token` way, once per process; `undefined` when the host offers none. */
function exchangeIdToken(host: DiscoveredHost, idToken: string, signal: AbortSignal | undefined): Promise<string | undefined> {
  const entry = host.discovery.authorization.find((way) => way.type === "id-token" && typeof way.url === "string");
  if (!entry) return Promise.resolve(undefined);
  let found = exchanged.get(host.address);
  if (!found) {
    found = issuedToken(host, entry.url!, { token: idToken }, "ERR_DEPLOY_TOKEN_INVALID", `${DEPLOY_ID_TOKEN_ENV} was refused by ${host.address}: no trust there accepts its issuer and claims`, signal).then(
      (issued) => issued.token,
    );
    exchanged.set(host.address, found);
    found.catch(() => exchanged.delete(host.address));
  }
  return found;
}

/**
 * One exchange of the host's `authorization` (`sign-in-code` or `id-token`): no credential, no
 * `Idempotency-Key`, the answer a deploy token for exactly this host.
 */
export async function issuedToken(
  host: DiscoveredHost,
  url: string,
  body: Readonly<Record<string, string>>,
  refusedCode: "ERR_DEPLOY_TOKEN_INVALID" | "ERR_DEPLOY_SIGN_IN_CODE_INVALID",
  refusedMessage: string,
  signal: AbortSignal | undefined,
): Promise<IssuedToken> {
  if (new URL(url).origin !== new URL(host.address).origin) {
    throw new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED", `${host.address} names an exchange at ${url}, off its own origin; nothing was sent.`, { address: host.address });
  }
  let status: number;
  let text: string;
  try {
    const answer = await openRequest({
      method: "POST",
      url,
      headers: { "content-type": "application/json", accept: "application/json" },
      body: Buffer.from(JSON.stringify(body)),
      ...(host.ca !== undefined ? { ca: host.ca } : {}),
      ...(signal ? { signal } : {}),
    });
    status = answer.status;
    text = (await readBody(answer, 1024 * 1024)).toString("utf8");
  } catch (error) {
    if (error instanceof WireUnreachable) throw new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNREACHABLE", `${host.address} could not be reached: ${error.message}`, { address: host.address }, { cause: error });
    throw error;
  }
  if (status === 401) throw new DeployError(refusedCode, `${refusedMessage}.`, { address: host.address });
  if (status !== 200) throw new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED", `${host.address} answered ${status} to the exchange at ${url}.`, { address: host.address });
  let issued: IssuedToken;
  try {
    issued = JSON.parse(text) as IssuedToken;
    if (typeof issued.token !== "string" || decodeToken(issued.token).kind !== "deploy" || decodeToken(issued.token).address !== host.address) throw new Error("not a deploy token for this host");
  } catch {
    throw new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED", `${host.address} answered its exchange with no deploy token for itself.`, { address: host.address });
  }
  return { token: issued.token, expiresAt: typeof issued.expiresAt === "string" ? issued.expiresAt : null };
}

/** A sign-in code exchanged for a deploy token of its host. */
export async function exchangeSignInCode(host: DiscoveredHost, code: string, signal?: AbortSignal): Promise<IssuedToken> {
  const entry = host.discovery.authorization.find((way) => way.type === "sign-in-code" && typeof way.url === "string");
  if (!entry) {
    throw new DeployError("ERR_DEPLOY_SIGN_IN_CODE_INVALID", `${host.address} takes no sign-in code; it signs in by ${host.discovery.authorization.map((way) => way.type).join(", ") || "nothing it names"}.`, { address: host.address });
  }
  return issuedToken(
    host,
    entry.url!,
    { code },
    "ERR_DEPLOY_SIGN_IN_CODE_INVALID",
    `The sign-in code was refused by ${host.address}: it is used, older than 15 minutes, or unknown there. Make another with \`telo-control-plane sign-in\``,
    signal,
  );
}
