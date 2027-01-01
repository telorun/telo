import type { ConversationOwner } from "@telorun/ai-conversation";
import { isInvokeError, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import type { TaskRecord } from "./branch-tasks.js";
import { ERR_CONVERSATION_TASK_NOT_FOUND } from "./chat-refusals.js";
import { isChatEndpoint } from "./conversation-controller.js";
import { ownedHeader } from "./conversation-ownership.js";
import { operationsOf, type OperationCall } from "./operation-call.js";
import { toldTasks, wireEntry } from "./wire-shapes.js";

const SLOTS = ["read", "entries", "readTask"] as const;

interface EntryReaderResource extends Record<string, unknown> {
  metadata: { name: string; module?: string };
  conversation?: unknown;
}

/** The private controller behind AiChat.ConversationEntries. */
class EntryReader implements ResourceInstance {
  private readonly ops: Record<(typeof SLOTS)[number], OperationCall>;

  constructor(
    private readonly resource: EntryReaderResource,
    private readonly ctx: ResourceContext,
  ) {
    this.ops = operationsOf(ctx, resource, "AiChat.ConversationEntries", SLOTS);
  }

  async invoke(
    inputs: { id: string; owner: ConversationOwner | null; through?: string; limit?: unknown; cursor?: string },
    ctx?: InvokeContext,
  ) {
    await ownedHeader(this.ops.read, inputs.id, inputs.owner, ctx);
    const page = await this.ops.entries.invoke(
      {
        conversation: inputs.id,
        ...(inputs.through === undefined ? {} : { through: inputs.through }),
        ...(inputs.limit === undefined ? {} : { limit: inputs.limit }),
        ...(inputs.cursor === undefined ? {} : { cursor: inputs.cursor }),
      },
      ctx,
    );
    const rows = page.rows as Array<Record<string, any>>;
    const told = await this.tasksToldBy(rows, inputs.id, ctx);
    const shown = this.ctx
      .resolveRef(
        this.resource.conversation,
        isChatEndpoint,
        () => `AiChat.ConversationEntries "${this.resource.metadata.name}": 'conversation'`,
        "AiChat.Conversation",
      )
      .showsSubagentWork();
    return {
      rows: rows.map((row) => wireEntry(row, inputs.id, told, shown)),
      total: page.total,
      next: page.next ?? null,
    };
  }

  /** The tasks the page's notifications tell of: on the entry that started each
   *  when the page holds it, read by id otherwise. A notification naming no task of
   *  the conversation has nothing to show. */
  private async tasksToldBy(
    rows: Array<Record<string, any>>,
    conversation: string,
    ctx: InvokeContext | undefined,
  ): Promise<Map<string, TaskRecord>> {
    const tasks = new Map(rows.flatMap((row) => (row.tasks ?? []) as TaskRecord[]).map((task) => [task.id, task]));
    for (const id of new Set(rows.flatMap(toldTasks))) {
      if (tasks.has(id)) continue;
      try {
        tasks.set(id, await this.ops.readTask.invoke({ conversation, id }, ctx));
      } catch (err) {
        if (!isInvokeError(err) || err.code !== ERR_CONVERSATION_TASK_NOT_FOUND) throw err;
      }
    }
    return tasks;
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: EntryReaderResource, ctx: ResourceContext): Promise<EntryReader> {
  return new EntryReader(resource, ctx);
}
