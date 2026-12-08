import { certificatesUrl, MAX_CERTIFICATES_BYTES, readCertificates } from "@telorun/deploy-protocol";
import { createHash } from "node:crypto";
import { DeployError } from "./deploy-error.js";
import { askAgainWhileLost, openRequest, readBody, WireUnreachable } from "./control-plane-wire.js";

/** The variable naming the authority to pin for a control plane whose credential names none. */
export const CA_SHA256_ENV = "TELO_DEPLOY_CA_SHA256";

const FINGERPRINT = /^[0-9a-f]{64}$/;

/**
 * The fingerprint `TELO_DEPLOY_CA_SHA256` names, read from the environment the process started with —
 * never an env file, which a commit could fill to pin an attacker's authority for a real address.
 */
export function caFingerprintFromEnvironment(env: NodeJS.ProcessEnv): string | undefined {
  const value = env[CA_SHA256_ENV];
  if (value === undefined || value === "") return undefined;
  if (!FINGERPRINT.test(value)) {
    throw new DeployError(
      "ERR_DEPLOY_CA_SHA256_INVALID",
      `${CA_SHA256_ENV} is not the SHA-256 of a certificate: write 64 lowercase hex digits, as \`telo-control-plane ca show\` prints them.`,
    );
  }
  return value;
}

/**
 * The fingerprint a request to `address` pins: the credential's own when it names one, else the
 * environment's. The two disagreeing is a host that cannot be told apart from another; nothing is sent.
 */
export function pinnedFingerprint(address: string, credentialCa: string | undefined, environmentCa: string | undefined): string | undefined {
  if (credentialCa !== undefined && environmentCa !== undefined && credentialCa !== environmentCa) {
    throw new DeployError(
      "ERR_DEPLOY_CONTROL_PLANE_MISMATCH",
      `The credential for ${address} pins another authority than ${CA_SHA256_ENV} names; nothing was sent. Unset ${CA_SHA256_ENV}, or sign in again with a credential of that authority.`,
      { address },
    );
  }
  return credentialCa ?? environmentCa;
}

const authorities = new Map<string, Promise<string>>();

/**
 * The one certificate of `address`'s authority whose SHA-256 (DER) is `fingerprint`, as PEM: fetched
 * unverified and with no credential from `/.well-known/telo-ca.pem`, and then the only root its
 * requests trust. A file holding no such certificate is a host that cannot be verified.
 */
export function pinnedAuthority(address: string, fingerprint: string, signal?: AbortSignal): Promise<string> {
  const key = `${address} ${fingerprint}`;
  let found = authorities.get(key);
  if (!found) {
    found = fetchAuthority(address, fingerprint, signal);
    authorities.set(key, found);
    found.catch(() => authorities.delete(key));
  }
  return found;
}

/** As many tries as any other repeatable request of the deploy client. */
const AUTHORITY_ATTEMPTS = 5;

async function fetchAuthority(address: string, fingerprint: string, signal: AbortSignal | undefined): Promise<string> {
  const url = certificatesUrl(address);
  let text: string;
  try {
    const { answer, body } = await askAgainWhileLost(async () => {
      const opened = await openRequest({ method: "GET", url, unverified: true, ...(signal ? { signal } : {}) });
      return { answer: opened, body: await readBody(opened, MAX_CERTIFICATES_BYTES + 1) };
    }, AUTHORITY_ATTEMPTS, signal);
    if (answer.status !== 200) {
      throw new DeployError(
        "ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED",
        `${address} answered ${answer.status} for ${url}, so the authority its credential pins cannot be had; nothing was sent to it.`,
        { address },
      );
    }
    text = body.toString("utf8");
  } catch (error) {
    if (error instanceof DeployError) throw error;
    if (error instanceof WireUnreachable) {
      throw new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNREACHABLE", `${address} could not be reached for its authority: ${error.message}`, { address }, { cause: error });
    }
    throw error;
  }
  const certificate = (readCertificates(text) ?? []).find((der) => createHash("sha256").update(der).digest("hex") === fingerprint);
  if (certificate === undefined) {
    throw new DeployError(
      "ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED",
      `${url} holds no certificate whose SHA-256 is the one the credential pins (${fingerprint}); ${address} cannot be verified, and nothing was sent to it.`,
      { address },
    );
  }
  const base64 = Buffer.from(certificate).toString("base64").replace(/.{1,64}/g, "$&\n");
  return `-----BEGIN CERTIFICATE-----\n${base64}-----END CERTIFICATE-----\n`;
}
