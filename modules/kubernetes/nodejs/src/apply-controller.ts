import { toPlainJson, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { answerFailure, rejected } from "./kubernetes-failures.js";
import { connectionOf, kindMissFailure, objectOf, requestKind, type OperationResource } from "./operation-support.js";

/** The one name every apply of this module is made under. */
const FIELD_MANAGER = "telo";

interface ApplyInputs {
  object: {
    apiVersion: string;
    kind: string;
    metadata: { name: string; namespace?: string };
  };
}

/**
 * Kubernetes.Apply — server-side apply of one object as field manager `telo`,
 * forcing conflicts, in the connection's namespace. The object is the server's
 * to validate; only a namespace of another connection is refused here.
 */
class KubernetesApply implements ResourceInstance<ApplyInputs, { object: unknown }> {
  constructor(
    private readonly resource: OperationResource,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(inputs: ApplyInputs, invokeCtx?: InvokeContext): Promise<{ object: unknown }> {
    const connection = connectionOf(this.resource, this.ctx, "Apply");
    const { apiVersion, kind, metadata } = inputs.object;
    if (metadata.namespace !== undefined && metadata.namespace !== connection.namespace) {
      throw rejected(
        `${kind} "${metadata.name}" names the namespace ${metadata.namespace}, and this connection acts in ${connection.namespace} only`,
      );
    }
    const body = JSON.stringify(toPlainJson(inputs.object));
    const sent = await requestKind(connection, apiVersion, kind, invokeCtx, (served) => ({
      method: "PATCH",
      path: connection.objectPath(served, metadata.name),
      query: { fieldManager: FIELD_MANAGER, force: "true" },
      contentType: "application/apply-patch+yaml",
      body,
    }));
    if (sent.outcome !== "answered") throw kindMissFailure(connection, apiVersion, kind, sent);
    if (sent.answer.status !== 200 && sent.answer.status !== 201) throw answerFailure(sent.answer);
    return { object: objectOf(sent.answer, sent.call) };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: OperationResource, ctx: ResourceContext): Promise<KubernetesApply> {
  return new KubernetesApply(resource, ctx);
}
