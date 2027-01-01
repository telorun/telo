import { InvokeError } from "@telorun/sdk";
import { publishedModelOf } from "./agent-spans.js";
import { assertUniqueCallId, normalizeToolCall } from "./agent-tools.js";
import type { ReplyPart } from "./stream-fold.js";
import type { AgentStreamPart, CompletionResult, FinishReason, ToolCall, Usage } from "./types.js";
import { withTokenQuantity } from "./usage.js";

/**
 * What one model call adds to an agent's stream, for the agent's own calls and a
 * subagent's alike.
 */

/** Reads a streamed reply's parts as an agent forwards them. */
export class ReplyParts {
  /** The reply's calls so far, each with the id it keeps for the rest of the run. */
  readonly toolCalls: ToolCall[] = [];

  constructor(
    private readonly label: string,
    /** The call may not use a tool: one it asks for all the same is dropped, with
     *  its argument deltas. */
    private readonly withholdToolCalls: boolean,
  ) {}

  /** `part` as it is forwarded, or nothing for one that is dropped. */
  read(part: ReplyPart): ReplyPart | undefined {
    if (part.type !== "tool-call" && part.type !== "tool-call-delta") return part;
    if (this.withholdToolCalls) return undefined;
    if (part.type === "tool-call-delta") {
      // The id is the model's to assign: a consumer joins a delta to its call by
      // it, so one without it can be joined to nothing.
      if (part.toolCallId) return part;
      throw new InvokeError(
        "ERR_CONTRACT_VIOLATION",
        `${this.label}: the model's stream carried a 'tool-call-delta' with no 'toolCallId'. Every delta names the id of the 'tool-call' that completes it.`,
      );
    }
    const toolCall = normalizeToolCall(part.toolCall);
    assertUniqueCallId(toolCall, this.toolCalls, this.label);
    this.toolCalls.push(toolCall);
    return { type: "tool-call", toolCall };
  }
}

/** A buffered reply as the parts a streaming model would have sent, its text whole. */
export function replyParts({ content, text, toolCalls, providerState }: CompletionResult): ReplyPart[] {
  const parts: ReplyPart[] = [];
  for (const part of content) {
    if (part.type === "reasoning") parts.push({ type: "reasoning-delta", delta: part.text });
  }
  if (text) parts.push({ type: "text-delta", delta: text });
  for (const part of content) {
    if (part.type !== "text" && part.type !== "reasoning" && part.type !== "tool-call") {
      parts.push({ type: "content-part", part });
    }
  }
  for (const toolCall of toolCalls ?? []) parts.push({ type: "tool-call", toolCall });
  if (providerState !== undefined && providerState !== null) parts.push({ type: "provider-state", providerState });
  return parts;
}

/** The record of one completed call of `model`. */
export function stepFinish(model: unknown, usage: Usage, finishReason: FinishReason): AgentStreamPart {
  const id = publishedModelOf(model);
  return {
    type: "step-finish",
    ...(id === undefined ? {} : { model: id }),
    usage: withTokenQuantity(usage),
    finishReason,
  };
}
