import type { ConversationOwner } from "@telorun/ai-conversation";
import { Stream, isInvokeError, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { ownedHeader } from "./conversation-ownership.js";
import { operationsOf, type OperationCall } from "./operation-call.js";
import { deletionKey, pendingRows } from "./pending-tasks.js";

const SLOTS = ["read", "pendingTasks", "journalCancel", "journalSink", "delete"] as const;
/**
 * Why the mark cannot be claimed: another deletion holds it, or the key of an
 * earlier one that failed has expired and its removal marker remains.
 */
const UNMARKABLE = new Set(["ERR_JOURNAL_KEY_BUSY", "ERR_JOURNAL_KEY_REMOVED"]);

interface DeleterResource extends Record<string, unknown> {
  metadata: { name: string; module?: string };
}

/**
 * The private controller behind AiChat.DeleteConversation: asks the running
 * turn and the background tasks to stop, then deletes the conversation, which releases its files in the
 * same write; an expiry pass removes their bytes.
 */
class ConversationDeleter implements ResourceInstance {
  private readonly ops: Record<(typeof SLOTS)[number], OperationCall>;

  constructor(resource: DeleterResource, ctx: ResourceContext) {
    this.ops = operationsOf(ctx, resource, "AiChat.DeleteConversation", SLOTS);
  }

  async invoke(inputs: { id: string; owner: ConversationOwner | null }, ctx?: InvokeContext) {
    const header = await ownedHeader(this.ops.read, inputs.id, inputs.owner, ctx);
    const remove = async () => {
      if (header.turn !== null && header.turn !== undefined) {
        await this.ops.journalCancel.invoke({ key: String(header.turn) }, ctx);
      }
      for (const task of await pendingRows(this.ops, inputs.id, ctx)) {
        if (task.state === "running") await this.ops.journalCancel.invoke({ key: task.id }, ctx);
      }
      await this.ops.delete.invoke({ conversation: inputs.id }, ctx);
    };
    // The deletion runs under its mark, claimed before the tasks are listed: a
    // task recorded after the listing finds the mark, and its tool never starts.
    async function* marked(): AsyncGenerator<never> {
      await remove();
    }
    try {
      await this.ops.journalSink.invoke({ key: deletionKey(inputs.id), resume: true, input: new Stream(marked()) }, ctx);
    } catch (err) {
      if (!isInvokeError(err) || !UNMARKABLE.has(err.code)) throw err;
      await remove();
    }
    return {};
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: DeleterResource, ctx: ResourceContext): Promise<ConversationDeleter> {
  return new ConversationDeleter(resource, ctx);
}
