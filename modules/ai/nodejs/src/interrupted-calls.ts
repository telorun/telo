import { pendingCalls, type Conversation, type PendingCalls, type TextCallDeriver } from "./conversation.js";
import { textCallResult, textResultPart } from "./text-calls.js";
import type { AgentStreamPart, Message } from "./types.js";

/**
 * The calls an earlier run left behind: a run whose caller holds its tasks, and
 * was given no decision, never runs one. The caller starts runs nobody asked
 * for, and a call a person stopped, or whose process died, may have taken
 * effect — so it is recorded as interrupted before the first model call.
 */

const INTERRUPTED =
  "Error: This call was interrupted before it returned. It is unknown whether its work took effect. " +
  "Do not call it again unless the user asks.";

/** The calls of the conversation's last reply no tool message answers — also
 *  when a person's message follows them — and the text calls it leaves pending,
 *  which only a conversation ending with that reply does. */
export function interruptedCalls(
  messages: readonly Message[],
  deriveTextCalls: TextCallDeriver,
): PendingCalls {
  let turn = messages.length - 1;
  while (turn >= 0 && messages[turn]!.role !== "assistant") turn--;
  const answered = new Set(messages.slice(turn + 1).map((message) => message.toolCallId));
  return {
    calls: (messages[turn]?.toolCalls ?? []).filter((call) => !answered.has(call.id)),
    textCalls: pendingCalls(messages, deriveTextCalls).textCalls,
  };
}

/** Record each interrupted call's result, as a settled call's is: nothing is
 *  dispatched, judged or traced. */
export async function* recordInterrupted(
  { calls, textCalls }: PendingCalls,
  conversation: Conversation,
): AsyncGenerator<AgentStreamPart, void> {
  for (const { id, name } of calls) {
    yield { type: "tool-result", toolResult: { toolCallId: id, name, content: INTERRUPTED, error: true } };
    yield await conversation.append({ role: "tool", content: INTERRUPTED, toolCallId: id });
  }
  if (textCalls.length === 0) return;
  const parts = [];
  for (const call of textCalls) {
    const content = textCallResult(call, INTERRUPTED);
    yield { type: "tool-result", toolResult: { toolCallId: call.id, name: call.tool, content, error: true, origin: "text" } };
    parts.push(textResultPart(call, content));
  }
  yield await conversation.append({ role: "user", content: parts });
}
