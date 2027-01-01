import { InvokeError, type InvokeContext } from "@telorun/sdk";
import type { Keeping } from "./attachment-content.js";
import type { OperationCall } from "./operation-call.js";
import { plainEvent } from "./part-events.js";
import { ReplyRecords } from "./reply-records.js";
import { isTextResults } from "./wire-shapes.js";

/** Where a run stands in the tree, as the store records it and a client reads it. */
interface Run {
  id: string;
  name: string;
  toolCallId: string;
  parentId?: string;
}

const runOf = ({ id, name, toolCallId, parentId }: Run): Run => ({
  id,
  name,
  toolCallId,
  ...(parentId === undefined ? {} : { parentId }),
});

/** A run's messages a viewer reads: the model's turns, its tools' results, and
 *  the results of its text calls. What the run was asked is not among them. */
const isStep = (message: Record<string, any>) =>
  message.role === "assistant" || message.role === "tool" || isTextResults(message);

/**
 * What a turn does with the runs of its subagents: each `subagent-*` part becomes
 * its events, and each message of a run is stored under the call that started it
 * as it commits. Runs of every depth arrive side by side.
 */
export class SubagentSteps {
  private readonly runs = new Map<string, ReplyRecords>();

  constructor(
    private readonly append: OperationCall,
    private readonly produced: Keeping & { binding: { conversation: string; turn: string } },
    private readonly reply: ReplyRecords,
    private readonly ctx: InvokeContext,
  ) {}

  async *records(part: Record<string, any>): AsyncGenerator<Record<string, unknown>> {
    if (part.type === "subagent-start") {
      yield { type: "subagent-start", subagentRun: runOf(part.subagentRun) };
      return;
    }
    const run = runOf(part.subagentRun);
    const records = this.recordsOf(run.id);
    const event = (event: Record<string, unknown>) => ({ type: "subagent-event", subagentRunId: run.id, event });
    const inner = part.subagentPart as Record<string, any>;
    switch (inner.type) {
      case "text-delta":
      case "reasoning-delta":
      case "tool-call-delta":
      case "tool-call":
        yield event(plainEvent(inner)!);
        break;
      case "content-part": {
        const content = await records.content(inner.part);
        if (content) yield event(content);
        break;
      }
      case "tool-result": {
        const { toolCallId, content, error } = inner.toolResult;
        yield event(await records.result(toolCallId, content, error === true));
        break;
      }
      // A background task of the run ended: the call's second result, stored too.
      case "task-finish": {
        const { toolCall, state, content } = inner.task;
        const failed = state !== "completed";
        yield event(await records.result(toolCall.id, content, failed));
        await this.store(run, records, { role: "tool", toolCallId: toolCall.id, content, ...(failed ? { error: true } : {}) });
        break;
      }
      case "message":
        if (isStep(inner.message)) await this.store(run, records, inner.message);
        break;
    }
  }

  private recordsOf(id: string): ReplyRecords {
    let records = this.runs.get(id);
    if (!records) this.runs.set(id, (records = new ReplyRecords(this.produced)));
    return records;
  }

  private async store(run: Run, records: ReplyRecords, message: Record<string, any>): Promise<void> {
    const caller = run.parentId === undefined ? this.reply : this.runs.get(run.parentId);
    const entry = caller?.callEntries.get(run.toolCallId);
    if (entry === undefined) {
      throw new InvokeError(
        "ERR_CONTRACT_VIOLATION",
        `The agent reported the subagent run '${run.id}' of call '${run.toolCallId}', which no message of its caller holds.`,
      );
    }
    const stored = await this.append.invoke(
      { ...this.produced.binding, run, entry, message: await records.stored(message), attachments: [] },
      this.ctx,
    );
    records.hold(message, stored.id);
  }
}
