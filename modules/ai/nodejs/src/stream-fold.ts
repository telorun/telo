import type { ContentPart, FinishReason, StreamPart, ToolCall, Usage } from "./types.js";

/** One streamed answer, folded into the pieces of a buffered one. */
export interface FoldedStream {
  text: string;
  content: ContentPart[];
  toolCalls: ToolCall[];
  /** The last state the stream carried, if any. */
  providerState?: unknown;
  /** The stream's terminator, absent unless it carried exactly one. */
  finish?: { usage: Usage; finishReason: FinishReason };
}

/** A part of a reply, short of the terminator. */
export type ReplyPart = Exclude<StreamPart, { type: "finish" }>;

/**
 * Drain a model's stream into one answer. Every part type is folded, not just
 * text: dropping `provider-state` would lose the reasoning chain across a tool
 * loop. What the stream throws is what this throws. `read` is given every part but
 * `finish`, whose call completed and was billed, and answers the part to fold, or
 * nothing for one that is dropped.
 */
export async function foldStream(
  parts: AsyncIterable<StreamPart>,
  read?: (part: ReplyPart) => ReplyPart | undefined | Promise<ReplyPart | undefined>,
): Promise<FoldedStream> {
  const texts: string[] = [];
  const reasoning: string[] = [];
  const contentParts: ContentPart[] = [];
  const toolCalls: ToolCall[] = [];
  const finishes: Array<{ usage: Usage; finishReason: FinishReason }> = [];
  let providerState: unknown;
  for await (const sent of parts) {
    const part = sent.type === "finish" || !read ? sent : await read(sent);
    if (!part) continue;
    switch (part.type) {
      case "text-delta":
        texts.push(part.delta);
        break;
      case "reasoning-delta":
        reasoning.push(part.delta);
        break;
      case "content-part":
        contentParts.push(part.part);
        break;
      case "tool-call":
        toolCalls.push(part.toolCall);
        break;
      case "provider-state":
        providerState = part.providerState;
        break;
      case "finish":
        finishes.push({ usage: part.usage, finishReason: part.finishReason });
        break;
    }
  }
  const text = texts.join("");
  return {
    text,
    content: [
      ...(texts.length === 0 ? [] : [{ type: "text", text } as ContentPart]),
      ...(reasoning.length === 0 ? [] : [{ type: "reasoning", text: reasoning.join("") } as ContentPart]),
      ...contentParts,
    ],
    toolCalls,
    ...(providerState === undefined ? {} : { providerState }),
    ...(finishes.length === 1 ? { finish: finishes[0] } : {}),
  };
}
