import type { InvokeContext } from "@telorun/sdk";
import { ATTACHMENT_SCHEME, attachmentKey } from "./chat-ids.js";
import type { OperationCall } from "./operation-call.js";

/**
 * A message's or a result's content between its two forms: as a store keeps it,
 * each media part naming an attachment, and as a model is sent it, each holding
 * the bytes.
 */

const MEDIA = new Set(["image", "audio", "video", "file"]);

type Part = Record<string, any>;

export const isMedia = (part: Part): boolean => MEDIA.has(part.type);

/** A blob's content, read whole. */
export async function bytesOf(output: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of output) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** `content` as a model is sent it: every attachment it refers to loaded into a `data` part. */
export async function loadedContent<T>(blobGet: OperationCall, content: T, ctx: InvokeContext): Promise<T> {
  if (!Array.isArray(content)) return content;
  const loaded: Part[] = [];
  for (const part of content as Part[]) {
    if (!isMedia(part) || typeof part.uri !== "string" || !part.uri.startsWith(ATTACHMENT_SCHEME)) {
      loaded.push(part);
      continue;
    }
    const { uri, ...rest } = part;
    const found = await blobGet.invoke({ key: attachmentKey(uri.slice(ATTACHMENT_SCHEME.length)) }, ctx);
    loaded.push({ ...rest, data: await bytesOf(found.output) });
  }
  return loaded as T;
}

/** What keeping media takes: `binding` holds a turn's files to its conversation
 *  from the start; without it a file is pending until a write names it. */
export interface Keeping {
  ops: { registerAttachment: OperationCall; blobPut: OperationCall };
  binding?: { conversation: string; turn: string };
  /** Told each new attachment's id. */
  kept?(id: string): void;
  ctx: InvokeContext;
}

/** A media part's bytes kept as a new attachment, the part then referring to it. */
export async function keptPart(part: Part, { ops, binding, kept, ctx }: Keeping): Promise<Part> {
  if (!isMedia(part) || part.data === undefined) return part;
  const { data, ...rest } = part;
  const bytes = data instanceof Uint8Array ? data : Buffer.from(String(data), "base64");
  const mediaType = String(part.mediaType ?? "application/octet-stream");
  const { id } = await ops.registerAttachment.invoke(
    {
      ...(typeof part.name === "string" && part.name.length > 0 ? { name: part.name } : {}),
      ...(binding === undefined ? {} : { binding }),
    },
    ctx,
  );
  await ops.blobPut.invoke({ key: attachmentKey(id), content: bytes, contentType: mediaType }, ctx);
  kept?.(id);
  return { ...rest, uri: `${ATTACHMENT_SCHEME}${id}`, mediaType };
}

/** `content` as a store can keep it: every media part carrying bytes kept as an attachment. */
export async function keptContent<T>(content: T, keeping: Keeping): Promise<T> {
  if (!Array.isArray(content)) return content;
  const kept: Part[] = [];
  for (const part of content as Part[]) kept.push(await keptPart(part, keeping));
  return kept as T;
}
