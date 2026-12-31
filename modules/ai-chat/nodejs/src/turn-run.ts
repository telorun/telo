import { InvokeError, type CancellationSource, type InvokeContext, type Logger } from "@telorun/sdk";
import { keptContent, keptPart, loadedContent, type Keeping } from "./attachment-content.js";
import { missingStartAnswers } from "./branch-tasks.js";
import { mintId } from "./chat-ids.js";
import { plainEvent } from "./part-events.js";
import type { TurnOperations, TurnPlan } from "./turn-plan.js";
import type { TurnTasks } from "./turn-tasks.js";
import { wirePart, wireToolResult } from "./wire-shapes.js";

/** The turn a run belongs to. */
export interface TurnIdentity {
  conversation: string;
  turn: string;
}

/** A stored message as the model is sent it: every attachment it refers to
 *  loaded into a `data` part. */
async function forModel(ops: TurnOperations, message: Record<string, any>, ctx: InvokeContext) {
  return { ...message, content: await loadedContent(ops.blobGet, message.content, ctx) };
}

/** The user message a turn appends: its context, its text, then its attachments
 *  by reference. */
function userMessage(text: string, { context, media }: TurnPlan): Record<string, unknown> {
  if (context === undefined && media.length === 0) return { role: "user", content: text };
  return {
    role: "user",
    content: [...(context ? [context] : []), ...(text.length > 0 ? [{ type: "text", text }] : []), ...media],
  };
}

/** How much of a reply is kept for naming its conversation. */
const REPLY_KEPT = 4000;

/**
 * The records of one turn, as its journal sink pulls them: the human decisions,
 * the answers of background starts an earlier turn ended before storing, and the
 * user message — none for a turn that decides or that the server started, where
 * `text` is undefined — are stored first, then each agent part becomes its
 * `Conversation.Event` and each `message` part is appended to the store. A
 * record is yielded before the store write it leads to, so whatever reaches the
 * store was journaled first, except a task's start, whose event is the row it
 * created — and nothing is stored once the journal refuses.
 * `beforeEnd` runs with the reply's text before the terminal event, so what it
 * writes — a title — is read by a client the turn's end prompts to read again.
 */
export async function* turnRecords(
  ops: TurnOperations,
  identity: TurnIdentity,
  plan: TurnPlan,
  text: string | undefined,
  tasks: TurnTasks,
  ctx: InvokeContext,
  agentOutput: (iterator: AsyncIterator<Record<string, any>>) => void,
  beforeEnd?: (reply: string) => Promise<void>,
): AsyncGenerator<Record<string, unknown>> {
  const { conversation, turn } = identity;
  // What the agent produces is the conversation's from its registration — refused
  // once another turn is current — so it is readable as soon as its part is shown.
  const produced: Keeping = { ops, binding: { conversation, turn }, ctx };
  for (const decision of plan.decisions) {
    await ops.recordApproval.invoke(
      {
        conversation,
        turn,
        id: decision.id,
        entry: plan.asking,
        toolCallId: decision.toolCallId,
        decision: { approved: decision.approved, ...(decision.reason === undefined ? {} : { reason: decision.reason }) },
      },
      ctx,
    );
  }
  const messages = [];
  for (const row of plan.history) messages.push(await forModel(ops, row.message, ctx));
  let last = plan.parent;
  for (const message of missingStartAnswers(plan.history)) {
    last = (await ops.append.invoke({ conversation, parent: last, turn, message }, ctx)).id;
    messages.push(message);
  }
  if (text !== undefined) {
    const message = userMessage(text, plan);
    const stored = await ops.append.invoke({ conversation, parent: last, turn, message, attachments: plan.attachments }, ctx);
    last = stored.id;
    messages.push(await forModel(ops, message, ctx));
  }
  const { output } = await ops.agent.invoke(
    {
      messages,
      ...(plan.decisions.length === 0
        ? {}
        : {
            approvals: plan.decisions.map((d) => ({
              toolCallId: d.toolCallId,
              approved: d.approved,
              ...(d.reason === undefined ? {} : { reason: d.reason }),
            })),
          }),
      tasks: await tasks.input(plan.history),
    },
    ctx,
  );
  const iterator = (output as AsyncIterable<Record<string, any>>)[Symbol.asyncIterator]();
  agentOutput(iterator);
  // The entry holding each tool call, for the approvals recorded against it; a
  // deciding turn starts from the calls it was asked about.
  const callEntries = new Map<string, string>();
  const asking = plan.history.find((row) => row.id === plan.asking);
  for (const call of (asking?.message.toolCalls ?? []) as Array<{ id: string }>) callEntries.set(call.id, asking!.id);
  const record = (toolCallId: string, id: string, decision?: { approved: boolean; reason?: string }) =>
    ops.recordApproval.invoke(
      {
        conversation,
        turn,
        id,
        entry: callEntries.get(toolCallId) ?? last,
        toolCallId,
        ...(decision ? { decision } : {}),
      },
      ctx,
    );
  let reply = "";
  while (true) {
    const step = await iterator.next();
    if (step.done) return;
    const part = step.value;
    const plain = plainEvent(part);
    if (plain) {
      if (plain.type === "text-delta" && reply.length < REPLY_KEPT) reply += String(plain.text ?? "");
      if (part.type === "finish" && beforeEnd) await beforeEnd(reply);
      yield plain;
      // The terminal event: nothing the turn stores comes after it, so the
      // turn ends here and a client may send as soon as it has read it.
      if (part.type === "finish") return;
      continue;
    }
    switch (part.type) {
      case "provider-state":
        break;
      case "message": {
        const told = tasks.notification(part.message);
        if (told) yield* told.events;
        const message = told?.message ?? {
          ...part.message,
          content: await keptContent(part.message.content, produced),
        };
        const stored = await ops.append.invoke({ conversation, parent: last, turn, message }, ctx);
        last = stored.id;
        for (const call of (part.message.toolCalls ?? []) as Array<{ id: string }>) callEntries.set(call.id, stored.id);
        break;
      }
      case "content-part": {
        const shown = wirePart(await keptPart(part.part, produced), conversation);
        if (shown) yield { type: "content", part: shown };
        break;
      }
      case "tool-result": {
        const result = part.toolResult;
        const content = await keptContent(result.content, produced);
        yield {
          type: "tool-result",
          id: result.toolCallId,
          result: result.output !== undefined ? result.output : wireToolResult(content, conversation),
          ...(result.error === true ? { isError: true } : {}),
        };
        break;
      }
      case "task-start":
        yield await tasks.started(part.task, callEntries.get(part.task.toolCall.id)!);
        break;
      case "task-cancel":
        await tasks.cancel(part.taskId);
        break;
      case "tool-approval-decision": {
        const decided = part.approvalDecision;
        // A deferred call is named by the approval request that follows it.
        if (decided.decision === "defer") break;
        const id = mintId("apr_");
        const decision = {
          approved: decided.decision === "approve",
          ...(decided.reason === undefined ? {} : { reason: decided.reason }),
        };
        yield { type: "approval-decision", id, ...decision };
        await record(decided.toolCallId, id, decision);
        break;
      }
      case "tool-approval-request": {
        const call = part.toolCall;
        const id = mintId("apr_");
        yield { type: "approval-request", id, toolCallId: call.id, name: call.name, arguments: call.arguments ?? {} };
        await record(call.id, id);
        break;
      }
      default:
        throw new InvokeError(
          "ERR_CONTRACT_VIOLATION",
          `The agent emitted a '${String(part.type)}' part, which no conversation event carries.`,
        );
    }
  }
}

/**
 * What a turn's journal sink pulls. When the sink stops — a cancel request, a
 * refused write — it ends this input, and the stop reaches the agent: its
 * output is ended, which aborts the model call or tools in flight; before the
 * agent runs, the turn's own cancellation stops the store call in flight.
 */
export class TurnInput implements AsyncIterableIterator<Record<string, unknown>> {
  private agent?: AsyncIterator<Record<string, any>>;
  private readonly records: AsyncGenerator<Record<string, unknown>>;

  constructor(
    build: (agentOutput: (iterator: AsyncIterator<Record<string, any>>) => void) => AsyncGenerator<Record<string, unknown>>,
    private readonly stop: CancellationSource,
    private readonly log: Logger,
    private readonly turn: string,
  ) {
    this.records = build((iterator) => {
      this.agent = iterator;
    });
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  async next(): Promise<IteratorResult<Record<string, unknown>>> {
    const step = await this.records.next();
    if (step.done) this.closeAgent();
    return step;
  }

  /** Ends the agent's stream without waiting for it; false when it has none. */
  private closeAgent(): boolean {
    if (!this.agent?.return) return false;
    this.agent.return().catch((err: unknown) =>
      this.log.warn("The agent's stream failed while its turn was stopped", {
        turn: this.turn,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return true;
  }

  async return(value?: unknown): Promise<IteratorResult<Record<string, unknown>>> {
    if (!this.closeAgent()) this.stop.cancel("the turn's journal stopped taking records");
    return this.records.return(value as never);
  }
}
