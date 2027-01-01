import { contentToText } from "./content.js";
import type { Message } from "./types.js";

/**
 * Which assistant message a turn carried in a provider's state is: the one with
 * the turn's calls under the same ids in order — and, for a turn that made none,
 * with its text, since nothing else tells one answer from another. Turns that
 * read alike are told apart by their order in the conversation.
 */

export interface CarriedTurnKey {
  callIds: readonly string[];
  /** Read only for a turn that made no call. */
  text: string;
}

function turnsReadingAs(messages: readonly Message[], { callIds, text }: CarriedTurnKey): number[] {
  const found: number[] = [];
  messages.forEach((message, index) => {
    if (message.role !== "assistant") return;
    const calls = message.toolCalls ?? [];
    if (calls.length !== callIds.length || calls.some((call, i) => call.id !== callIds[i])) return;
    if (callIds.length === 0 && contentToText(message.content) !== text) return;
    found.push(index);
  });
  return found;
}

/** A call-less turn with no text reads like any empty message, so it is none. */
const identifiable = ({ callIds, text }: CarriedTurnKey): boolean => callIds.length > 0 || text !== "";

/**
 * The position, among the turns that read as `key`, of the reply answering
 * `messages` — what its state is kept with. Absent for a turn nothing could
 * find again, which is not worth carrying.
 */
export function carriedTurnOrdinal(
  messages: readonly Message[],
  key: CarriedTurnKey,
): number | undefined {
  return identifiable(key) ? turnsReadingAs(messages, key).length : undefined;
}

/** The index of the message a carried turn is, or nothing when the conversation
 *  no longer holds it. */
export function findCarriedTurn(
  messages: readonly Message[],
  key: CarriedTurnKey,
  ordinal: number,
): number | undefined {
  return identifiable(key) ? turnsReadingAs(messages, key)[ordinal] : undefined;
}
