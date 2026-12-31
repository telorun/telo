import { taskNotFound, type ConversationOwner } from "@telorun/ai-conversation";
import { isInvokeError, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import type { TaskRecord } from "./branch-tasks.js";
import { ERR_CONVERSATION_NOT_FOUND } from "./chat-refusals.js";
import { ownedHeader } from "./conversation-ownership.js";
import { operationsOf, type OperationCall } from "./operation-call.js";
import { reconciled } from "./pending-tasks.js";

const SLOTS = ["read", "readTask", "settleTask", "journalRead", "journalCancel"] as const;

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

  async invoke(inputs: { conversation: string; id: string; owner: ConversationOwner | null }, ctx?: InvokeContext) {
    const { conversation, id, owner } = inputs;
    try {
      await ownedHeader(this.ops.read, conversation, owner, ctx);
    } catch (err) {
      // Another owner's task reads as the conversation having none of that id.
      if (isInvokeError(err) && err.code === ERR_CONVERSATION_NOT_FOUND) throw taskNotFound(id, conversation);
      throw err;
    }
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
