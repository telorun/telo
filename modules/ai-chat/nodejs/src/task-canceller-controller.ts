import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import type { TaskRecord } from "./branch-tasks.js";
import { operationsOf, type OperationCall } from "./operation-call.js";
import { reconciled } from "./pending-tasks.js";

const SLOTS = ["readTask", "settleTask", "journalRead", "journalCancel"] as const;

interface CancellerResource extends Record<string, unknown> {
  metadata: { name: string; module?: string };
}

/** The private controller behind AiChat.CancelTask: asks the replica running a
 *  task to stop it, through its journal key. A running task whose key has already
 *  ended lost its runner, and is settled here. */
class TaskCanceller implements ResourceInstance {
  private readonly ops: Record<(typeof SLOTS)[number], OperationCall>;

  constructor(resource: CancellerResource, ctx: ResourceContext) {
    this.ops = operationsOf(ctx, resource, "AiChat.CancelTask", SLOTS);
  }

  async invoke(inputs: { conversation: string; id: string }, ctx?: InvokeContext) {
    const { conversation, id } = inputs;
    const task: TaskRecord = await this.ops.readTask.invoke({ conversation, id }, ctx);
    if (task.state === "running") {
      const { outcome } = await this.ops.journalCancel.invoke({ key: id }, ctx);
      if (outcome === "requested") return { outcome: "requested" };
      await reconciled(this.ops, task, ctx);
    }
    return { outcome: "ended" };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: CancellerResource, ctx: ResourceContext): Promise<TaskCanceller> {
  return new TaskCanceller(resource, ctx);
}
