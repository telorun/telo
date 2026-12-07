import { controlPlaneAddress } from "./address";
import { discover, type ControlPlane } from "./discovery";

/**
 * Which control plane the browser build belongs to: the one `/config.json`
 * names as `controlPlaneUrl` (a Studio hosted apart from it), else the origin
 * that served the page when that origin is a control plane, else — under
 * `vite dev` — the build's `VITE_TELO_CONTROL_PLANE_URL`. The desktop build
 * has none here — its control planes are the shell's.
 */
export async function findPageControlPlane(env: {
  config: Record<string, unknown> | null;
  origin: string;
  fetch: typeof fetch;
  /** `VITE_TELO_CONTROL_PLANE_URL` of a development build. */
  developmentUrl?: string;
}): Promise<ControlPlane | null> {
  const configured = env.config?.controlPlaneUrl;
  if (configured !== undefined && configured !== null && configured !== "") {
    return named(configured, "the controlPlaneUrl /config.json names", env.fetch);
  }
  const own = controlPlaneAddress(env.origin);
  if (own) {
    let answer;
    try {
      answer = await discover(own, env.fetch);
    } catch {
      // An origin that answers no discovery (the dev server, a static host) is
      // no control plane.
      answer = null;
    }
    if (answer?.kind === "control-plane") return answer.controlPlane;
  }
  if (env.developmentUrl && env.developmentUrl.trim() !== "") {
    return named(env.developmentUrl, "VITE_TELO_CONTROL_PLANE_URL", env.fetch);
  }
  return null;
}

async function named(text: unknown, source: string, fetchImpl: typeof fetch): Promise<ControlPlane> {
  const address = controlPlaneAddress(text);
  if (!address) throw new Error(`${source} is not a server address: ${String(text)}`);
  const answer = await discover(address, fetchImpl);
  if (answer.kind !== "control-plane") {
    throw new Error(`${address}, ${source}, is not a server Studio can sign in to.`);
  }
  return answer.controlPlane;
}

/** The sign-in code a control plane hands over in the fragment
 *  (`#sign-in-code=tsc_…`), and the fragment left once it is taken out. */
export function signInCodeOf(hash: string): { code: string; rest: string } | null {
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  if (fragment === "") return null;
  const params = new URLSearchParams(fragment);
  const code = params.get("sign-in-code");
  if (!code) return null;
  params.delete("sign-in-code");
  const rest = params.toString();
  return { code, rest: rest === "" ? "" : `#${rest}` };
}

const REDIRECT_PARAMS = ["code", "state", "iss", "error", "error_description", "error_uri"] as const;

/** Whether the query is an authorization's answer, and the query without it. */
export function authorizationAnswerOf(search: string): { answer: URLSearchParams; rest: string } | null {
  const params = new URLSearchParams(search);
  if (!params.has("state") || !(params.has("code") || params.has("error"))) return null;
  const answer = new URLSearchParams();
  for (const name of REDIRECT_PARAMS) {
    const value = params.get(name);
    if (value !== null) answer.set(name, value);
    params.delete(name);
  }
  const rest = params.toString();
  return { answer, rest: rest === "" ? "" : `?${rest}` };
}
