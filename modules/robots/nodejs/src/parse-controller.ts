import { InvokeError, integerInput, type ResourceManifest } from "@telorun/sdk";
import { DEFAULT_MAX_BYTES, parseRobots } from "./parse.js";
import type { Rules } from "./rules.js";

interface ParseResource extends ResourceManifest {
  maxBytes?: unknown;
}

/** The first `limit` bytes of a stream as text. Stopping the iteration ends the producer, so a larger body is never read to its end. */
async function readPrefix(source: AsyncIterable<unknown>, limit: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of source) {
    if (!(chunk instanceof Uint8Array)) {
      throw new InvokeError("ERR_INPUT_INVALID", "Robots.Parse: `text` is a stream whose chunk is not bytes.");
    }
    chunks.push(chunk.subarray(0, limit - size));
    size += chunks[chunks.length - 1].byteLength;
    if (size >= limit) break;
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** The rules in a byte stream, of which at most `maxBytes` and one more byte are
 *  read: the one byte past the limit is what tells a cut file from one of exactly that size. */
export async function parseRobotsStream(source: AsyncIterable<unknown>, maxBytes: number = DEFAULT_MAX_BYTES): Promise<Rules> {
  return parseRobots(await readPrefix(source, maxBytes + 1), maxBytes);
}

export function create(resource: ParseResource) {
  const maxBytes = integerInput(resource.maxBytes) ?? DEFAULT_MAX_BYTES;
  return {
    async invoke({ text }: { text: unknown }): Promise<Rules> {
      if (typeof text === "string") return parseRobots(text, maxBytes);
      if (typeof text === "object" && text !== null && Symbol.asyncIterator in text) {
        return parseRobotsStream(text as AsyncIterable<unknown>, maxBytes);
      }
      throw new InvokeError("ERR_INPUT_INVALID", "Robots.Parse: `text` must be text or a stream of bytes.");
    },
  };
}
