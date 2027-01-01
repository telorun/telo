import { keptContent, keptPart, type Keeping } from "./attachment-content.js";
import { wirePart, wireToolResult } from "./wire-shapes.js";

/**
 * What one run's parts leave behind for the records after them, the reply's own
 * run and each subagent's alike: the entry holding each call, and each result's
 * kept content, which its tool message stores again.
 */
export class ReplyRecords {
  /** The entry holding each call; the latest one, where an id repeats. */
  readonly callEntries = new Map<string, string>();
  private readonly results = new Map<string, unknown>();

  constructor(private readonly produced: Keeping & { binding: { conversation: string; turn: string } }) {}

  hold(message: Record<string, any>, entry: string): void {
    for (const call of [...(message.toolCalls ?? []), ...(message.textCalls ?? [])] as Array<{ id: string }>) {
      this.callEntries.set(call.id, entry);
    }
  }

  /** A `content` event, or nothing for a part a viewer does not draw. */
  async content(part: Record<string, any>): Promise<Record<string, unknown> | undefined> {
    const shown = wirePart(await keptPart(part, this.produced), this.produced.binding.conversation);
    return shown && { type: "content", part: shown };
  }

  /** A `tool-result` event: what the model was told, as the entry will hold it. */
  async result(id: string, content: unknown, failed: boolean): Promise<Record<string, unknown>> {
    const kept = await keptContent(content, this.produced);
    this.results.set(id, kept);
    return {
      type: "tool-result",
      id,
      result: wireToolResult(kept, this.produced.binding.conversation),
      ...(failed ? { isError: true } : {}),
    };
  }

  /** `message` as the store keeps it. A tool message refers to the media its
   *  result's event already does. */
  async stored(message: Record<string, any>): Promise<Record<string, any>> {
    if (message.role === "tool" && this.results.has(message.toolCallId)) {
      const content = this.results.get(message.toolCallId);
      this.results.delete(message.toolCallId);
      return { ...message, content };
    }
    return { ...message, content: await keptContent(message.content, this.produced) };
  }
}
