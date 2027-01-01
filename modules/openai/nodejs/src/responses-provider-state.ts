import { carriedTurnOrdinal, findCarriedTurn, type CarriedTurnKey, type Message } from "@telorun/ai";
import { isRecord, type Members } from "./openai-answer-shape.js";

/**
 * The turns of a run carried between requests: each one's output items in their
 * order, as the endpoint returned them — a reasoning item's `encrypted_content`
 * and a message's `phase` among them. A call's arguments are left out, since the
 * assistant message holds them.
 *
 * The state is TAGGED, and the tag is checked before replay: an item minted by one
 * model on one dialect is meaningless to another, and a transcript legitimately
 * moves between them. Replaying a foreign item is a 400 at best; dropping it
 * costs the reasoning, which is what the chain is allowed to lose.
 */

export interface CarriedResponsesTurn {
  /** The turn's place among the assistant messages that read as it does. */
  ordinal: number;
  items: Members[];
}

export interface ResponsesProviderState {
  api: "responses";
  model: string;
  /** The declaring resource, MODULE-QUALIFIED. A model id alone is not identity:
   *  two resources can name the same model over DIFFERENT accounts — a direct
   *  endpoint and a gateway — and an opaque item minted by one is refused by the
   *  other. */
  resource: string;
  turns: CarriedResponsesTurn[];
}

interface StateOwner {
  model: string;
  metadata: { name: string; module?: string };
}

/** `<module>.<name>`, unique across the application. */
function qualifiedName({ metadata: { module, name } }: StateOwner): string {
  return module ? `${module}.${name}` : name;
}

const isCarriedTurn = (value: unknown): value is CarriedResponsesTurn =>
  isRecord(value) &&
  typeof value.ordinal === "number" &&
  Array.isArray(value.items) &&
  value.items.every(isRecord);

function isOwnState(state: unknown, owner: StateOwner): state is ResponsesProviderState {
  return (
    isRecord(state) &&
    state.api === "responses" &&
    state.model === owner.model &&
    state.resource === qualifiedName(owner) &&
    Array.isArray(state.turns) &&
    state.turns.every(isCarriedTurn)
  );
}

/** The text a turn's items hold, as the contract's `text` joins it. */
export function textOfItems(items: Members[]): string {
  let text = "";
  for (const item of items) {
    if (item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (isRecord(part) && part.type === "output_text" && typeof part.text === "string") {
        text += part.text;
      }
    }
  }
  return text;
}

/** What a turn's items are found again by. */
function keyOf(items: Members[]): CarriedTurnKey {
  return {
    callIds: items.filter((item) => item.type === "function_call").map((item) => item.call_id as string),
    text: textOfItems(items),
  };
}

/** The carried turns the conversation still holds, by the index of their
 *  message, in conversation order. */
export function carriedTurns(
  providerState: unknown,
  owner: StateOwner,
  messages: readonly Message[],
): Map<number, CarriedResponsesTurn> {
  if (!isOwnState(providerState, owner)) return new Map();
  const found: Array<[number, CarriedResponsesTurn]> = [];
  for (const turn of providerState.turns) {
    const index = findCarriedTurn(messages, keyOf(turn.items), turn.ordinal);
    if (index !== undefined) found.push([index, turn]);
  }
  return new Map(found.sort((a, b) => a[0] - b[0]));
}

/** Whether the contract's own fields cannot rebuild an item. */
const mustBeCarried = (item: Members): boolean =>
  item.type !== "function_call" && (item.type !== "message" || item.phase !== undefined);

function withoutCallArguments(item: Members): Members {
  if (item.type !== "function_call") return item;
  const { arguments: omitted, ...named } = item;
  return named;
}

/**
 * The state to carry to the next request: the turns `carried` into this one, and
 * its answer when that holds reasoning, a `phase` or an item this module does not
 * read. A `function_call` item names its call by `call_id`.
 */
export function providerStateAfter(
  answer: Members[],
  carried: ReadonlyMap<number, CarriedResponsesTurn>,
  messages: readonly Message[],
  owner: StateOwner,
): ResponsesProviderState | undefined {
  const turns = [...carried.values()];
  if (answer.some(mustBeCarried)) {
    const ordinal = carriedTurnOrdinal(messages, keyOf(answer));
    if (ordinal !== undefined) turns.push({ ordinal, items: answer.map(withoutCallArguments) });
  }
  if (turns.length === 0) return undefined;
  return { api: "responses", model: owner.model, resource: qualifiedName(owner), turns };
}
