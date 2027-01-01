import type { ContentPart } from "./content.js";
import type { Message } from "./types.js";

/**
 * The prompt-cache mark an agent sets on a step that offers tools: the model is
 * sent this conversation again, one step longer, so everything up to its last
 * message is a prefix it can read from the cache.
 */

/** The part types a caller sends, which are the ones that may be marked. */
const MARKABLE = new Set(["text", "image", "audio", "video", "file"]);

/** `messages` with `cacheBreakpoint` on the last message, as a copy: no message
 *  of the conversation's record changes. */
export function markedForCache(messages: Message[]): Message[] {
  const last = messages.at(-1);
  if (!last) return messages;
  const parts: ContentPart[] =
    typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content;
  let marked = parts.length - 1;
  while (marked >= 0 && !MARKABLE.has(parts[marked]!.type)) marked--;
  if (marked < 0) return messages;
  const content = parts.map((part, index) =>
    index === marked ? ({ ...part, cacheBreakpoint: true } as ContentPart) : part,
  );
  return [...messages.slice(0, -1), { ...last, content }];
}
