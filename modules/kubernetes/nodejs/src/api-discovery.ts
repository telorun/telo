import type { ApiAnswer } from "./api-transport.js";

/** A kind the cluster serves, where its objects live. */
export interface ServedKind {
  /** `/api/v1` or `/apis/<group>/<version>`. */
  base: string;
  /** The resource name in URLs (`clusters`). */
  plural: string;
}

export type KindLookup =
  | { outcome: "served"; kind: ServedKind }
  | { outcome: "cluster-scoped" }
  /** `versions` are the other versions of the group that serve the kind; none means no version does. */
  | { outcome: "unserved"; versions: string[] };

/** Reads one API path; a non-2xx answer other than 404 is the caller's failure. */
export type DiscoveryGet = (path: string) => Promise<ApiAnswer | undefined>;

interface ResourceEntry {
  name?: unknown;
  kind?: unknown;
  namespaced?: unknown;
}

function splitApiVersion(apiVersion: string): { group: string; version: string } {
  const slash = apiVersion.indexOf("/");
  return slash === -1
    ? { group: "", version: apiVersion }
    : { group: apiVersion.slice(0, slash), version: apiVersion.slice(slash + 1) };
}

function baseOf(group: string, version: string): string {
  return group === "" ? `/api/${version}` : `/apis/${group}/${version}`;
}

/** An answer that is not JSON is a server that did not answer as an API server does. */
export function parseJson<T>(answer: ApiAnswer, failure: (answer: ApiAnswer) => Error): T {
  try {
    return JSON.parse(answer.text) as T;
  } catch {
    throw failure(answer);
  }
}

/** The entry of a resource list serving `kind` (sub-resources such as `x/status` excluded). */
async function findResource(
  get: DiscoveryGet,
  base: string,
  kind: string,
  failure: (answer: ApiAnswer) => Error,
): Promise<ResourceEntry | undefined> {
  const answer = await get(base);
  if (answer === undefined) return undefined;
  if (answer.status !== 200) throw failure(answer);
  const list = parseJson<{ resources?: ResourceEntry[] }>(answer, failure);
  return (list.resources ?? []).find(
    (entry) => entry.kind === kind && typeof entry.name === "string" && !entry.name.includes("/"),
  );
}

/**
 * Finds where `kind` of `apiVersion` is served, from API discovery. A version the cluster
 * does not serve answers 404, which `get` reports as `undefined`.
 */
export async function discoverKind(
  get: DiscoveryGet,
  apiVersion: string,
  kind: string,
  failure: (answer: ApiAnswer) => Error,
): Promise<KindLookup> {
  const { group, version } = splitApiVersion(apiVersion);
  const base = baseOf(group, version);
  const found = await findResource(get, base, kind, failure);
  if (found) {
    return found.namespaced === true
      ? { outcome: "served", kind: { base, plural: found.name as string } }
      : { outcome: "cluster-scoped" };
  }
  if (group === "") return { outcome: "unserved", versions: [] };

  const groupAnswer = await get(`/apis/${group}`);
  if (groupAnswer === undefined) return { outcome: "unserved", versions: [] };
  if (groupAnswer.status !== 200) throw failure(groupAnswer);
  const others = (parseJson<{ versions?: Array<{ version?: unknown }> }>(groupAnswer, failure).versions ?? [])
    .map((entry) => entry.version)
    .filter((other): other is string => typeof other === "string" && other !== version);
  const versions: string[] = [];
  for (const other of others) {
    if (await findResource(get, baseOf(group, other), kind, failure)) versions.push(other);
  }
  return { outcome: "unserved", versions };
}
