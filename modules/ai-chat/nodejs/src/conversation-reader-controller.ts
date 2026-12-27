import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { isRunning } from "./conversation-lister-controller.js";
import { operationsOf, type OperationCall } from "./operation-call.js";
import { pendingRows, reconciled } from "./pending-tasks.js";
import { wireSummary, wireTask } from "./wire-shapes.js";

const SLOTS = ["read", "pendingTasks", "settleTask", "journalRead"] as const;

interface ReaderResource extends Record<string, unknown> {
  metadata: { name: string; module?: string };
}

/**
 * The private controller behind AiChat.ReadConversation. A task is listed until
 * its journal key ends, and the tasks are read before the turn: the key outlives
 * the start of the turn that tells of the task, so a summary listing no task
 * already shows any turn one started. A task whose runner died is settled here.
 */
class ConversationReader implements ResourceInstance {
  private readonly ops: Record<(typeof SLOTS)[number], OperationCall>;

  constructor(resource: ReaderResource, ctx: ResourceContext) {
    this.ops = operationsOf(ctx, resource, "AiChat.ReadConversation", SLOTS);
  }

  async invoke(inputs: { id: string }, ctx?: InvokeContext) {
    const rows = await pendingRows(this.ops, inputs.id, ctx);
    const read = await Promise.all(rows.map((row) => reconciled(this.ops, row, ctx)));
    const tasks = read.flatMap(({ record, open }) => (record && open ? [wireTask(record)] : []));
    const header = await this.ops.read.invoke({ conversation: inputs.id }, ctx);
    return { ...wireSummary(header, await isRunning(this.ops.journalRead, header.turn ?? null, ctx)), tasks };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: ReaderResource, ctx: ResourceContext): Promise<ConversationReader> {
  return new ConversationReader(resource, ctx);
}
