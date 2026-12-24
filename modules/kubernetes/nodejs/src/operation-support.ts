import type { InvokeContext, ResourceContext } from "@telorun/sdk";
import type { ApiAnswer, ApiCall } from "./api-transport.js";
import { parseJson, type KindLookup, type ServedKind } from "./api-discovery.js";
import { isClusterConnection, type ClusterConnection } from "./cluster-connection.js";
import { kindNotServed, rejected, unavailable } from "./kubernetes-failures.js";

export interface OperationResource {
  metadata: { name: string };
  connection?: unknown;
}

/** A kind with no place to send a request to. */
export type KindMiss = Exclude<KindLookup, { outcome: "served" }>;

/** The request sent where the kind is served and its answer, or why there is no such place. */
export type KindRequest = { outcome: "answered"; call: ApiCall; answer: ApiAnswer } | KindMiss;

export function connectionOf(resource: OperationResource, ctx: ResourceContext, kindName: string): ClusterConnection {
  return ctx.resolveRef(
    resource.connection,
    isClusterConnection,
    () => `Kubernetes.${kindName} "${resource.metadata.name}": 'connection'`,
    "Kubernetes.Connection",
  );
}

function sameKind(a: ServedKind, b: ServedKind): boolean {
  return a.base === b.base && a.plural === b.plural;
}

/**
 * Sends the request `build` makes where `kind` of `apiVersion` is served. A 404 may come from a
 * place learned earlier, so the kind is forgotten and looked up again; if it is served under a
 * changed resource name, the request is sent once more there.
 */
export async function requestKind(
  connection: ClusterConnection,
  apiVersion: string,
  kind: string,
  invokeCtx: InvokeContext | undefined,
  build: (served: ServedKind) => ApiCall,
): Promise<KindRequest> {
  const known = await connection.lookup(apiVersion, kind, invokeCtx);
  if (known.outcome !== "served") return known;
  const first = build(known.kind);
  const answer = await connection.call(first, invokeCtx);
  if (answer.status !== 404) return { outcome: "answered", call: first, answer };
  connection.forget(apiVersion, kind);
  const fresh = await connection.lookup(apiVersion, kind, invokeCtx);
  if (fresh.outcome !== "served") return fresh;
  if (sameKind(fresh.kind, known.kind)) return { outcome: "answered", call: first, answer };
  const again = build(fresh.kind);
  return { outcome: "answered", call: again, answer: await connection.call(again, invokeCtx) };
}

/** The refusal for a kind with no place to send a request to. */
export function kindMissFailure(connection: ClusterConnection, apiVersion: string, kind: string, miss: KindMiss): Error {
  return miss.outcome === "cluster-scoped" ? clusterScoped(connection, apiVersion, kind) : kindNotServed(apiVersion, kind);
}

/** The object an answer carries. A body that is not JSON is the server's failure; its text is never named. */
export function objectOf(answer: ApiAnswer, call: ApiCall): unknown {
  return parseJson<unknown>(answer, () =>
    unavailable(`The API server answered ${call.method} ${call.path} with a body that is not JSON`),
  );
}

export function clusterScoped(connection: ClusterConnection, apiVersion: string, kind: string): Error {
  return rejected(`${kind} of ${apiVersion} is cluster-scoped, and this connection acts in the namespace ${connection.namespace} only`);
}
