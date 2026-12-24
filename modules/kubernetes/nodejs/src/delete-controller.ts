import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import type { ApiCall } from "./api-transport.js";
import type { ServedKind } from "./api-discovery.js";
import { answerFailure } from "./kubernetes-failures.js";
import {
  connectionOf,
  kindMissFailure,
  requestKind,
  type KindMiss,
  type OperationResource,
} from "./operation-support.js";
import type { ClusterConnection } from "./cluster-connection.js";

interface DeleteInputs {
  apiVersion: string;
  kind: string;
  name: string;
}

/**
 * Kubernetes.Delete — sends the deletion, then reads the object once: it is gone
 * when the server no longer has it, and going while a finalizer holds it. A kind
 * the cluster serves in no version has no objects.
 */
class KubernetesDelete implements ResourceInstance<DeleteInputs, { deleted: boolean }> {
  constructor(
    private readonly resource: OperationResource,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(inputs: DeleteInputs, invokeCtx?: InvokeContext): Promise<{ deleted: boolean }> {
    const connection = connectionOf(this.resource, this.ctx, "Delete");
    const { apiVersion, kind, name } = inputs;
    const at = (method: "DELETE" | "GET") => (served: ServedKind): ApiCall => ({
      method,
      path: connection.objectPath(served, name),
    });
    const sent = await requestKind(connection, apiVersion, kind, invokeCtx, at("DELETE"));
    if (sent.outcome !== "answered") return goneOrRefused(connection, apiVersion, kind, sent);
    if (sent.answer.status === 404) return { deleted: true };
    if (sent.answer.status < 200 || sent.answer.status >= 300) throw answerFailure(sent.answer);
    const remaining = await requestKind(connection, apiVersion, kind, invokeCtx, at("GET"));
    if (remaining.outcome !== "answered") return goneOrRefused(connection, apiVersion, kind, remaining);
    if (remaining.answer.status === 404) return { deleted: true };
    if (remaining.answer.status !== 200) throw answerFailure(remaining.answer);
    return { deleted: false };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

/** A kind served in no version of its group has no objects left; any other kind not served is refused. */
function goneOrRefused(connection: ClusterConnection, apiVersion: string, kind: string, miss: KindMiss): { deleted: true } {
  if (miss.outcome === "unserved" && miss.versions.length === 0) return { deleted: true };
  throw kindMissFailure(connection, apiVersion, kind, miss);
}

export async function create(resource: OperationResource, ctx: ResourceContext): Promise<KubernetesDelete> {
  return new KubernetesDelete(resource, ctx);
}
