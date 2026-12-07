import { controlPlaneAddress, wellKnownUrl } from "./address";

/**
 * What `GET /.well-known/telo-deploy` says about a host, as far as Studio
 * acts on it. A control plane is the host whose discovery lists `oauth` with
 * itself as the issuer and `studio` as the client (deploy protocol §3.4); any
 * other host that answers a discovery (Telo Cloud's deploy API) is not one.
 */
export interface ControlPlane {
  address: string;
  name: string;
  /** Where the runner protocol is served, ending `/`; null when the host
   *  serves no editor sessions. */
  runner: string | null;
  oauth: { issuer: string; clientId: string; resource: string };
  /** The deploy API as the discovery serves it; null when it names no
   *  generation Studio speaks (1). */
  deploy: DeployApi | null;
}

/** What a deploy host's discovery tells a client before it sends anything. */
export interface DeployApi {
  /** The generation's base every request path is relative to. */
  url: string;
  features: string[];
  versionTypes: string[];
}

export type DiscoveryAnswer =
  | { kind: "control-plane"; controlPlane: ControlPlane }
  /** A deploy host that is not its own authorization server. */
  | { kind: "other-host" }
  /** No discovery: the address is not a deploy host at all (a plain runner). */
  | { kind: "none" };

const DISCOVERY_TIMEOUT_MS = 5_000;

/** A host that answered a discovery for another address: it is sent nothing. */
export class DiscoveryMismatchError extends Error {
  constructor(address: string, answered: unknown) {
    super(`${address} answered a discovery for another address (${String(answered)}); Studio sends it nothing.`);
    this.name = "DiscoveryMismatchError";
  }
}

/** Reads a discovery answer. Throws when the host cannot be asked, or answers
 *  a discovery that is not for the address asked (a client sends it nothing). */
export async function discover(address: string, fetchImpl: typeof fetch = fetch): Promise<DiscoveryAnswer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(wellKnownUrl(address, "telo-deploy"), {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    await response.body?.cancel();
    return { kind: "none" };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { kind: "none" };
  }
  return classifyDiscovery(address, body);
}

/** The answer a discovery document gives for `address`. */
export function classifyDiscovery(address: string, body: unknown): DiscoveryAnswer {
  if (typeof body !== "object" || body === null) return { kind: "none" };
  const doc = body as Record<string, unknown>;
  if (doc.protocol !== "telo-deploy") return { kind: "none" };
  if (controlPlaneAddress(doc.address) !== address) {
    throw new DiscoveryMismatchError(address, doc.address);
  }
  const ways = Array.isArray(doc.authorization) ? doc.authorization : [];
  const oauth = ways.find(
    (way): way is Record<string, unknown> =>
      typeof way === "object" &&
      way !== null &&
      (way as Record<string, unknown>).type === "oauth" &&
      controlPlaneAddress((way as Record<string, unknown>).issuer) === address &&
      (way as Record<string, unknown>).clientId === "studio",
  );
  if (!oauth) return { kind: "other-host" };
  const resource = controlPlaneAddress(oauth.resource) ?? address;
  const origin = new URL(address).origin;
  const runner =
    typeof doc.runner === "string" && doc.runner.endsWith("/") && sameOrigin(doc.runner, origin) ? doc.runner : null;
  return {
    kind: "control-plane",
    controlPlane: {
      deploy: deployApiOf(doc, origin),
      address,
      name: typeof doc.name === "string" && doc.name.trim() !== "" ? doc.name : new URL(address).host,
      runner,
      oauth: { issuer: address, clientId: "studio", resource },
    },
  };
}

function deployApiOf(doc: Record<string, unknown>, origin: string): DeployApi | null {
  const generations = Array.isArray(doc.generations) ? doc.generations : [];
  const first = generations.find(
    (g): g is Record<string, unknown> =>
      typeof g === "object" && g !== null && (g as Record<string, unknown>).generation === 1,
  );
  const url = first?.url;
  if (typeof url !== "string" || !url.endsWith("/") || !sameOrigin(url, origin)) return null;
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  return { url, features: strings(doc.features), versionTypes: strings(doc.versionTypes) };
}

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}
