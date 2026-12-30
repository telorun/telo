import { conversationNotFound, sameOwner, type ConversationOwner } from "@telorun/ai-conversation";
import type { InvokeContext } from "@telorun/sdk";
import type { OperationCall } from "./operation-call.js";

/** Refuses a header of another owner as an absent conversation, so an id says
 *  nothing about whose it is. */
export function requireOwner(
  header: { owner: ConversationOwner | null },
  conversation: string,
  owner: ConversationOwner | null,
): void {
  if (!sameOwner(header.owner, owner)) throw conversationNotFound(conversation);
}

/** A conversation's header, read for a caller and answered to its owner alone. */
export async function ownedHeader(
  read: OperationCall,
  conversation: string,
  owner: ConversationOwner | null,
  ctx: InvokeContext | undefined,
): Promise<Record<string, any>> {
  const header = await read.invoke({ conversation }, ctx);
  requireOwner(header as { owner: ConversationOwner | null }, conversation, owner);
  return header;
}
