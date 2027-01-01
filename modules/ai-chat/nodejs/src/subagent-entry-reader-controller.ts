import type { ConversationOwner } from "@telorun/ai-conversation";
import { isInvokeError, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { ERR_CONVERSATION_NOT_FOUND, ERR_CONVERSATION_SUBAGENT_RUN_NOT_FOUND, subagentRunNotFound } from "./chat-refusals.js";
import { isChatEndpoint } from "./conversation-controller.js";
import { ownedHeader } from "./conversation-ownership.js";
import { operationsOf, type OperationCall } from "./operation-call.js";
import { wireEntry } from "./wire-shapes.js";

const SLOTS = ["read", "subagentEntries"] as const;

interface ReaderResource extends Record<string, unknown> {
  metadata: { name: string; module?: string };
  conversation?: unknown;
}

/**
 * The private controller behind AiChat.SubagentEntries. A conversation that does
 * not show subagent work, one of another owner, an unknown one and an unknown run
 * answer alike, so an id says nothing about what is held.
 */
class SubagentEntryReader implements ResourceInstance {
  private readonly ops: Record<(typeof SLOTS)[number], OperationCall>;

  constructor(
    private readonly resource: ReaderResource,
    private readonly ctx: ResourceContext,
  ) {
    this.ops = operationsOf(ctx, resource, "AiChat.SubagentEntries", SLOTS);
  }

  async invoke(
    inputs: { conversation: string; id: string; owner: ConversationOwner | null; limit?: unknown; cursor?: string },
    ctx?: InvokeContext,
  ) {
    const endpoint = this.ctx.resolveRef(
      this.resource.conversation,
      isChatEndpoint,
      () => `AiChat.SubagentEntries "${this.resource.metadata.name}": 'conversation'`,
      "AiChat.Conversation",
    );
    if (!endpoint.showsSubagentWork()) throw subagentRunNotFound();
    try {
      await ownedHeader(this.ops.read, inputs.conversation, inputs.owner, ctx);
      const page = await this.ops.subagentEntries.invoke(
        {
          conversation: inputs.conversation,
          id: inputs.id,
          ...(inputs.limit === undefined ? {} : { limit: inputs.limit }),
          ...(inputs.cursor === undefined ? {} : { cursor: inputs.cursor }),
        },
        ctx,
      );
      return {
        rows: (page.rows as Array<Record<string, any>>).map((row) => wireEntry(row, inputs.conversation)),
        total: page.total,
        next: page.next ?? null,
      };
    } catch (err) {
      if (
        isInvokeError(err) &&
        (err.code === ERR_CONVERSATION_NOT_FOUND || err.code === ERR_CONVERSATION_SUBAGENT_RUN_NOT_FOUND)
      ) {
        throw subagentRunNotFound();
      }
      throw err;
    }
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: ReaderResource, ctx: ResourceContext): Promise<SubagentEntryReader> {
  return new SubagentEntryReader(resource, ctx);
}
