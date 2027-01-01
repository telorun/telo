import { carriedTurnOrdinal, findCarriedTurn, type CarriedTurnKey, type Message } from "@telorun/ai";
import type { Block, MessagesResource } from "./messages-request.js";

/**
 * The turns of a run carried between requests: each one's content blocks as the
 * endpoint returned them, which is the only form a thinking block's signature
 * survives in. A call's input is left out, since the assistant message holds it.
 *
 * The state is TAGGED, and the tag is checked before replay: blocks minted by one
 * model through one account mean nothing to another, and a transcript
 * legitimately moves between them. The resource is module-qualified, since a
 * resource name is unique only within its module.
 */

export interface CarriedMessagesTurn {
  /** The turn's place among the assistant messages that read as it does. */
  ordinal: number;
  content: Block[];
}

export interface MessagesProviderState {
  api: "messages";
  model: string;
  resource: string;
  turns: CarriedMessagesTurn[];
}

/** `<module>.<name>`, unique across the application. */
function qualifiedName(resource: { metadata: { name: string; module?: string } }): string {
  const { module, name } = resource.metadata;
  return module ? `${module}.${name}` : name;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const isCarriedTurn = (value: unknown): value is CarriedMessagesTurn =>
  isRecord(value) &&
  typeof value.ordinal === "number" &&
  Array.isArray(value.content) &&
  value.content.every(isRecord);

function isOwnState(state: unknown, resource: MessagesResource): state is MessagesProviderState {
  return (
    isRecord(state) &&
    state.api === "messages" &&
    state.model === resource.model &&
    state.resource === qualifiedName(resource) &&
    Array.isArray(state.turns) &&
    state.turns.every(isCarriedTurn)
  );
}

/** What a turn's blocks are found again by. */
function keyOf(content: Block[]): CarriedTurnKey {
  return {
    callIds: content.filter((block) => block.type === "tool_use").map((block) => block.id as string),
    text: content
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text as string)
      .join(""),
  };
}

/** The carried turns the conversation still holds, by the index of their
 *  message, in conversation order. */
export function carriedTurns(
  providerState: unknown,
  resource: MessagesResource,
  messages: readonly Message[],
): Map<number, CarriedMessagesTurn> {
  if (!isOwnState(providerState, resource)) return new Map();
  const found: Array<[number, CarriedMessagesTurn]> = [];
  for (const turn of providerState.turns) {
    const index = findCarriedTurn(messages, keyOf(turn.content), turn.ordinal);
    if (index !== undefined) found.push([index, turn]);
  }
  return new Map(found.sort((a, b) => a[0] - b[0]));
}

function withoutCallInput(block: Block): Block {
  if (block.type !== "tool_use") return block;
  const { input, ...named } = block;
  return named;
}

/**
 * The state to carry to the next request: the turns `carried` into this one, and
 * its answer when that holds something the contract's own fields cannot rebuild —
 * a thinking block, a redacted one, a block of a kind this module does not read.
 * A run whose answers were all text and tool calls carries none.
 */
export function providerStateAfter(
  answer: Block[],
  carried: ReadonlyMap<number, CarriedMessagesTurn>,
  messages: readonly Message[],
  resource: MessagesResource,
): MessagesProviderState | undefined {
  const turns = [...carried.values()];
  if (answer.some((block) => block.type !== "text" && block.type !== "tool_use")) {
    const ordinal = carriedTurnOrdinal(messages, keyOf(answer));
    if (ordinal !== undefined) turns.push({ ordinal, content: answer.map(withoutCallInput) });
  }
  if (turns.length === 0) return undefined;
  return { api: "messages", model: resource.model, resource: qualifiedName(resource), turns };
}
