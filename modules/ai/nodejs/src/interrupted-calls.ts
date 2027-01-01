import { contentToText } from "./content.js";
import type { Conversation, TextCallDeriver } from "./conversation.js";
import { textCallResult, textResultIds, textResultPart, type AnsweredTextCall } from "./text-calls.js";
import type { AgentStreamPart, Message, ToolCall } from "./types.js";

/**
 * The calls an earlier run left behind: a run whose caller holds its tasks, and
 * was given no decision, never runs one. The caller starts runs nobody asked
 * for, and a call a person stopped, or whose process died, may have taken
 * effect — so it is recorded as interrupted before the first model call.
 */

const INTERRUPTED =
  "Error: This call was interrupted before it returned. It is unknown whether its work took effect. " +
  "Do not call it again unless the user asks.";

/** The calls a run records as interrupted. */
export interface InterruptedCalls {
  calls: ToolCall[];
  textCalls: AnsweredTextCall[];
}

/**
 * The calls of the conversation's last reply nothing answers, also when a
 * person's message follows them. Its text calls are those the reply records in
 * `textCalls`, so a fence that was never a call is never reported; the blocks
 * each result names are read again from the text.
 */
export function interruptedCalls(
  messages: readonly Message[],
  deriveTextCalls: TextCallDeriver,
): InterruptedCalls {
  let turn = messages.length - 1;
  while (turn >= 0 && messages[turn]!.role !== "assistant") turn--;
  const reply = messages[turn];
  const after = messages.slice(turn + 1);
  const answered = new Set(after.map((message) => message.toolCallId));
  const answeredText = textResultIds(after);
  const recorded = reply?.textCalls ?? [];
  const derived = recorded.length > 0 ? deriveTextCalls(contentToText(reply!.content)) : [];
  return {
    calls: (reply?.toolCalls ?? []).filter((call) => !answered.has(call.id)),
    textCalls: recorded.flatMap(({ id, name }, index) => {
      if (answeredText.has(id)) return [];
      const read =
        derived.find((call) => call.id === id) ?? (derived[index]?.tool === name ? derived[index] : undefined);
      return [{ id, tool: name, blocks: read?.blocks ?? [] }];
    }),
  };
}

/** Record each interrupted call's result, as a settled call's is: nothing is
 *  dispatched, judged or traced. */
export async function* recordInterrupted(
  { calls, textCalls }: InterruptedCalls,
  conversation: Conversation,
): AsyncGenerator<AgentStreamPart, void> {
  for (const { id, name } of calls) {
    yield { type: "tool-result", toolResult: { toolCallId: id, name, content: INTERRUPTED, error: true } };
    yield await conversation.append({ role: "tool", content: INTERRUPTED, toolCallId: id, error: true });
  }
  if (textCalls.length === 0) return;
  const parts = [];
  for (const call of textCalls) {
    const content = textCallResult(call, INTERRUPTED);
    yield { type: "tool-result", toolResult: { toolCallId: call.id, name: call.tool, content, error: true, origin: "text" } };
    parts.push(textResultPart(call, content, true));
  }
  yield await conversation.append({ role: "user", content: parts });
}
