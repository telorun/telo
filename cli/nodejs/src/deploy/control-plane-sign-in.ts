import { decodeToken, normalizeAddress, TokenError, type Access } from "@telorun/deploy-protocol";
import { output } from "../output.js";
import type { SignInEvent } from "../sign-in/authorization-flows.js";
import { ControlPlane, type DiscoveredHost } from "./control-plane-client.js";
import { bearerCredential, connectControlPlane, discoverWithTrust, exchangeSignInCode, notSignedIn, type DeployAccess } from "./control-plane-connection.js";
import { authorizeOAuth, cliOAuthAuthorization, forgetGrantsOf } from "./control-plane-oauth.js";
import { DeployError, problemSentence, ControlPlaneRefusal } from "./deploy-error.js";
import type { DeployPrompts } from "./deploy-prompts.js";
import { problemOf } from "./deploy-report.js";

/** What a sign-in to a control plane answers, and `telo auth status` reports per control plane. */
export interface ControlPlaneSignInStatus {
  readonly address: string;
  readonly verified: boolean;
  readonly role: string | null;
  readonly principal?: Access["principal"];
  readonly expiresAt?: string | null;
  /** The sign-in replaced the deploy token kept for the address. */
  readonly replacedDeployToken?: boolean;
  readonly problem?: { readonly code: string; readonly message: string };
}

/** Whether `telo auth login`'s argument is a sign-in code rather than an address. */
export function isSignInCode(argument: string): boolean {
  return /^[a-z]{3}_/.test(argument);
}

export interface ControlPlaneLoginOptions {
  readonly access: DeployAccess;
  readonly prompts: DeployPrompts | null;
  readonly deviceCode?: boolean;
  /** Use only the host's `oauth` way: no deploy token or sign-in code is asked for. */
  readonly oauthOnly?: boolean;
  /** An account sign-in forgets the deploy token kept for the address, which would go before it. */
  readonly replacesDeployToken: boolean;
  readonly onEvent: (event: SignInEvent) => void;
  readonly signal: AbortSignal;
}

/**
 * `telo auth login <sign-in code or address>`: a sign-in code is exchanged at the address it names;
 * at an address, the first way the host offers that can be used here — a deploy token or a sign-in
 * code asked for at the terminal, or an OAuth authorization — and what it gives is kept on this
 * machine. Nothing is ever printed of a credential.
 */
export async function loginToControlPlane(argument: string, options: ControlPlaneLoginOptions): Promise<ControlPlaneSignInStatus> {
  const { access, prompts, signal } = options;
  if (isSignInCode(argument)) return keepIssued(await exchangeCode(argument, access, signal), access, signal);
  const address = normalizeAddress(argument);
  const host = await discoverWithTrust(address, undefined, access.env, signal);
  const oauth = cliOAuthAuthorization(host);
  for (const entry of host.discovery.authorization) {
    if ((entry.type === "token" || entry.type === "sign-in-code") && prompts && options.oauthOnly !== true) {
      const answer = (await prompts.ask(entry.type === "token" ? `Deploy token for ${address}` : `Sign-in code for ${address} (telo-control-plane sign-in prints one)`, true))?.trim();
      if (!answer) throw new DeployError("ERR_DEPLOY_NOT_SIGNED_IN", `No ${entry.type === "token" ? "token" : "sign-in code"} was given; nothing changed.`, { address });
      if (entry.type === "sign-in-code") return keepIssued(await exchangeCode(answer, access, signal, address), access, signal);
      return keepIssued({ host: await hostForToken(answer, address, access, signal), token: answer, expiresAt: null }, access, signal);
    }
    if (entry.type === "oauth" && oauth) {
      const { confirmed: status, replacedDeployToken } = await authorizeOAuth(host, oauth, access, {
        signal,
        onEvent: options.onEvent,
        onWarning: (warning) => output().errLine(`${output().stderr.warn("warning")}  ${warning}`),
        confirm: (credential) => confirmed(new ControlPlane(host, credential), signal),
        replacesDeployToken: options.replacesDeployToken,
        ...(options.deviceCode ? { deviceCode: true } : {}),
      });
      return replacedDeployToken ? { ...status, replacedDeployToken } : status;
    }
  }
  const error = notSignedIn(host);
  throw new DeployError(error.code, `${error.message} None of its ways can be used here${options.oauthOnly === true ? " by an account sign-in" : prompts ? "" : " without a terminal"}.`, error.details);
}

/** A sign-in code read for the address it names, and exchanged there. */
async function exchangeCode(code: string, access: DeployAccess, signal: AbortSignal, expected?: string): Promise<{ host: DiscoveredHost; token: string; expiresAt: string | null }> {
  let content;
  try {
    content = decodeToken(code);
  } catch (error) {
    if (!(error instanceof TokenError)) throw error;
    throw new DeployError("ERR_DEPLOY_SIGN_IN_CODE_INVALID", `That is no sign-in code: ${error.message}. \`telo-control-plane sign-in\` on the control plane's machine prints one.`);
  }
  if (content.kind !== "sign-in-code") {
    throw new DeployError(
      "ERR_DEPLOY_SIGN_IN_CODE_INVALID",
      content.kind === "deploy"
        ? "That is a deploy token, not a sign-in code; set it as TELO_DEPLOY_TOKEN."
        : content.kind === "enrollment"
          ? "That is an agent's enrollment token, not a sign-in code."
          : "That is not a sign-in code: `telo-control-plane sign-in` on the control plane's machine prints one.",
    );
  }
  if (expected !== undefined && content.address !== expected) {
    throw new DeployError("ERR_DEPLOY_SIGN_IN_CODE_INVALID", `That sign-in code is for ${content.address}, not ${expected}; nothing was sent.`, { address: expected });
  }
  const host = await discoverWithTrust(content.address, content.ca, access.env, signal);
  const issued = await exchangeSignInCode(host, code, signal);
  return { host: await hostForToken(issued.token, content.address, access, signal, host), token: issued.token, expiresAt: issued.expiresAt };
}

/** The host as a deploy token for it trusts it: discovered again where the token pins an authority the first discovery did not. */
async function hostForToken(token: string, address: string, access: DeployAccess, signal: AbortSignal, known?: DiscoveredHost): Promise<DiscoveredHost> {
  let content;
  try {
    content = decodeToken(token);
  } catch (error) {
    if (!(error instanceof TokenError)) throw error;
    throw new DeployError("ERR_DEPLOY_TOKEN_INVALID", `That is no deploy token: ${error.message}.`, { address });
  }
  if (content.kind !== "deploy" || content.address !== address) {
    throw new DeployError("ERR_DEPLOY_TOKEN_INVALID", `That is no deploy token for ${address}; it is never sent there.`, { address });
  }
  if (known && content.ca === undefined) return known;
  return discoverWithTrust(address, content.ca, access.env, signal);
}

/** Confirms the token with `GET access`, then keeps it in place of any earlier sign-in to the address. */
async function keepIssued(issued: { host: DiscoveredHost; token: string; expiresAt: string | null }, access: DeployAccess, signal: AbortSignal): Promise<ControlPlaneSignInStatus> {
  const status = await confirmed(new ControlPlane(issued.host, bearerCredential(issued.token, "the new sign-in", false)), signal);
  if (!access.credentials) throw new DeployError("ERR_DEPLOY_NOT_SIGNED_IN", "This machine has no per-user directory to keep the sign-in in (HOME, or LOCALAPPDATA on Windows, is unset); set TELO_DEPLOY_TOKEN instead.");
  const address = issued.host.address;
  await access.credentials.update((document) => ({
    document: { ...document, controlPlanes: { ...document.controlPlanes, [address]: { token: issued.token, expiresAt: issued.expiresAt ?? status.expiresAt ?? null, signedInAt: new Date().toISOString() } } },
    result: undefined,
  }));
  return status;
}

async function confirmed(controlPlane: ControlPlane, signal: AbortSignal): Promise<ControlPlaneSignInStatus> {
  const { body } = await controlPlane.call("getAccess", { signal });
  return { address: controlPlane.address, verified: true, role: body.role, principal: body.principal, expiresAt: body.expiresAt };
}

/** The line a person reads for a control plane's sign-in. */
export function signInLine(status: ControlPlaneSignInStatus): string {
  if (status.verified) {
    const principal = status.principal;
    // A person's `principal.id` is their account's, which `telo deploy members add` takes.
    const who =
      principal?.type === "token"
        ? `a token${principal.name ?? principal.id ? ` (${principal.name ?? principal.id})` : ""}`
        : principal?.type === "user"
          ? [principal.name, principal.id].filter(Boolean).join(", ")
          : (principal?.name ?? principal?.id ?? "a credential");
    return `Signed in to ${status.address} as ${who}${status.role ? ` (${status.role})` : ""}`;
  }
  return `Signed in to ${status.address}, not confirmed: ${status.problem?.message ?? "it did not answer"}`;
}

/**
 * `telo auth logout <address>`: forgets the sign-in to one control plane on this machine. The token
 * itself stays valid there until it is revoked or unused for 90 days, so the command that revokes it
 * is printed.
 */
export async function logoutOfControlPlane(argument: string, access: DeployAccess, signal: AbortSignal): Promise<{ forgotten: boolean; address: string; revoke: string | null; warnings: string[] }> {
  const address = normalizeAddress(argument);
  let revoke: string | null = null;
  const warnings: string[] = [];
  try {
    const controlPlane = await connectControlPlane(address, { ...access, env: withoutDeployCredentials(access.env) }, signal);
    const { body } = await controlPlane.call("getAccess", { signal });
    if (body.principal.type === "token") revoke = `telo deploy tokens revoke ${body.principal.id} --control-plane ${address}`;
  } catch (error) {
    // The sign-in is forgotten whatever the host says; how to revoke it is then the generic hint.
    const problem = problemOf(error);
    if (problem === undefined) throw error;
    warnings.push(`${address} could not say which token this sign-in holds: ${problem.message}`);
    revoke = `telo deploy tokens list --control-plane ${address}`;
  }
  let forgotten = false;
  if (access.credentials) {
    forgotten = await access.credentials.update((document) => {
      const held = address in document.controlPlanes;
      const controlPlanes = Object.fromEntries(Object.entries(document.controlPlanes).filter(([key]) => key !== address));
      return { document: { ...document, controlPlanes }, result: held };
    });
  }
  const grants = await forgetGrantsOf(address, access);
  if (grants.forgotten && !forgotten) revoke = null;
  return { forgotten: forgotten || grants.forgotten, address, revoke: forgotten ? revoke : null, warnings: forgotten || grants.forgotten ? [...warnings, ...grants.warnings] : grants.warnings };
}

/** Every control plane this machine keeps a sign-in to, each confirmed with `GET access`. */
export async function controlPlaneStatuses(access: DeployAccess, signal: AbortSignal): Promise<ControlPlaneSignInStatus[]> {
  if (!access.credentials) return [];
  const document = await access.credentials.read();
  const addresses = new Set([...Object.keys(document.controlPlanes), ...Object.values(document.grants).flatMap((grant) => Object.keys(grant.resources))]);
  const statuses: ControlPlaneSignInStatus[] = [];
  for (const address of [...addresses].sort()) {
    try {
      const controlPlane = await connectControlPlane(address, { ...access, env: withoutDeployCredentials(access.env) }, signal);
      statuses.push(await confirmed(controlPlane, signal));
    } catch (error) {
      const problem = problemOf(error);
      if (problem === undefined) throw error;
      statuses.push({ address, verified: false, role: null, problem: { code: problem.code, message: error instanceof ControlPlaneRefusal ? problemSentence(error.problem) : problem.message } });
    }
  }
  return statuses;
}

/** The environment with what overrides a kept sign-in removed, so the sign-in itself is what is asked about. */
function withoutDeployCredentials(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { TELO_DEPLOY_TOKEN: token, TELO_DEPLOY_ID_TOKEN: idToken, ...rest } = env;
  void token;
  void idToken;
  return rest;
}
