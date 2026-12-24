import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { answerFailure } from "./kubernetes-failures.js";
import {
  connectionOf,
  kindMissFailure,
  objectOf,
  requestKind,
  type OperationResource,
} from "./operation-support.js";

interface GetInputs {
  apiVersion: string;
  kind: string;
  name: string;
}

/** Kubernetes.Get — one object of the connection's namespace, or null when it does not exist. */
class KubernetesGet implements ResourceInstance<GetInputs, { object: unknown }> {
  constructor(
    private readonly resource: OperationResource,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(inputs: GetInputs, invokeCtx?: InvokeContext): Promise<{ object: unknown }> {
    const connection = connectionOf(this.resource, this.ctx, "Get");
    const sent = await requestKind(connection, inputs.apiVersion, inputs.kind, invokeCtx, (served) => ({
      method: "GET",
      path: connection.objectPath(served, inputs.name),
    }));
    if (sent.outcome !== "answered") throw kindMissFailure(connection, inputs.apiVersion, inputs.kind, sent);
    if (sent.answer.status === 404) return { object: null };
    if (sent.answer.status !== 200) throw answerFailure(sent.answer);
    return { object: objectOf(sent.answer, sent.call) };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: OperationResource, ctx: ResourceContext): Promise<KubernetesGet> {
  return new KubernetesGet(resource, ctx);
}
