import { InvokeError } from "@telorun/sdk";
import { contentToText } from "./content.js";
import { isNotificationMessage } from "./task-notification.js";
import type { ContentResolution } from "./content-resolution.js";
import { isTextResultMessage, textResultIds, type TextCall } from "./text-calls.js";
import type { AgentStreamPart, Message, ToolApproval, ToolCall } from "./types.js";

/** What a conversation asks of the run's content resolution. */
export type ReferenceResolution = Pick<ContentResolution, "messages" | "message">;

/**
 * The conversation of one agent run, as a record: the messages the run was
 * given, then every message it appends, in the order it appends them. Shared by
 * `Ai.Agent` and `Ai.AgentStream`, so what one returns as `messages` is what the
 * other emits as `message` parts.
 *
 * The record is append-only, so a tool's message lands when that tool finishes.
 * A model is always shown each assistant turn's tool messages in that turn's
 * call order — see {@link Conversation.forModel}.
 *
 * What it keeps for the model is the conversation as the model is sent it: each
 * message with the references the run's resolver claims resolved, resolved when
 * the message enters the conversation. The record keeps them as written.
 */
export class Conversation {
  /** What this run appended, in order. */
  readonly appended: Message[] = [];

  private constructor(
    private readonly sent: Message[],
    private readonly resolution: ReferenceResolution,
  ) {}

  /** The conversation a run was given, its references resolved. */
  static async start(
    initial: readonly Message[],
    resolution: ReferenceResolution,
  ): Promise<Conversation> {
    return new Conversation(await resolution.messages(initial), resolution);
  }

  /** Append a message, returning the part that reports it — the message as written. */
  async append(message: Message): Promise<Extract<AgentStreamPart, { type: "message" }>> {
    const sent = await this.resolution.message(message);
    this.sent.push(sent);
    this.appended.push(message);
    return { type: "message", message };
  }

  /** The conversation as a model request carries it. */
  forModel(): Message[] {
    return inCallOrder(this.sent);
  }
}

/**
 * `messages` with the results of each assistant turn's calls directly after it:
 * those of its calls in call order, then those of its text calls, wherever they
 * were recorded — a provider refuses a call whose result stands later. What
 * stood between — a notification told while a call waited for a decision, or a
 * message answering no call of the turn — follows them in its own order.
 */
export function inCallOrder(messages: readonly Message[]): Message[] {
  const ordered: Message[] = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    ordered.push(message);
    if (message.role !== "assistant") continue;
    const calls = message.toolCalls ?? [];
    const following: Message[] = [];
    while (i + 1 < messages.length && messages[i + 1]!.role !== "assistant") following.push(messages[++i]!);
    const position = (after: Message) => {
      if (isTextResultMessage(after)) return calls.length;
      const index = after.role === "tool" ? calls.findIndex((call) => call.id === after.toolCallId) : -1;
      return index === -1 ? calls.length + 1 : index;
    };
    // `sort` is stable, so equal positions keep the order they were appended in.
    ordered.push(...following.sort((a, b) => position(a) - position(b)));
  }
  return ordered;
}

/** The text calls an assistant turn yields, derived from its recorded text. */
export type TextCallDeriver = (text: string) => TextCall[];

/** The calls a conversation leaves pending, in the order they settle. */
export interface PendingCalls {
  /** The last assistant turn's calls no tool message answers, in call order. */
  calls: ToolCall[];
  /** Its text calls no `text-tool-result` part answers, in reply order. */
  textCalls: TextCall[];
}

/**
 * The calls a conversation leaves pending: when it ends with an assistant turn
 * followed only by what agents record after one — tool messages, text call
 * results and task notifications — those of the turn's calls nothing answers,
 * and its re-derived text calls minus those already answered. None when every
 * call is answered.
 */
export function pendingCalls(messages: readonly Message[], deriveTextCalls?: TextCallDeriver): PendingCalls {
  let turn = messages.length - 1;
  while (turn >= 0 && isRecordedAfterTurn(messages[turn]!)) turn--;
  const assistant = messages[turn];
  if (assistant?.role !== "assistant") return { calls: [], textCalls: [] };
  const after = messages.slice(turn + 1);
  const answered = new Set(after.map((message) => message.toolCallId));
  const answeredText = textResultIds(after);
  return {
    calls: (assistant.toolCalls ?? []).filter((call) => !answered.has(call.id)),
    textCalls: (deriveTextCalls?.(contentToText(assistant.content)) ?? []).filter(
      (call) => !answeredText.has(call.id),
    ),
  };
}

/** Whether a message is one an agent appends after the turn that asked, not a
 *  person's or a reply. */
function isRecordedAfterTurn(message: Message): boolean {
  return message.role === "tool" || isTextResultMessage(message) || isNotificationMessage(message);
}

/** What a run settles before it calls the model. */
export interface PendingWork extends PendingCalls {
  /** The caller's decisions, by call id. */
  approvals: Map<string, ToolApproval>;
}

/**
 * The pending calls of the conversation a run was given, with the caller's
 * decisions on them. Everything refused here is decidable from the input alone:
 * decisions beside a `prompt`, a decision for a call that is not pending, two
 * decisions for one call, and two pending calls sharing an id.
 */
export function pendingWork(
  initial: readonly Message[],
  inputs: { prompt?: string; approvals?: ToolApproval[] },
  label: string,
  deriveTextCalls?: TextCallDeriver,
): PendingWork {
  const refuse = (message: string) => new InvokeError("ERR_INVALID_INPUT", `${label}: ${message}`);
  const decisions = inputs.approvals ?? [];
  if (decisions.length > 0 && typeof inputs.prompt === "string") {
    throw refuse(
      "'approvals' decides the tool calls a conversation left pending, so it goes with 'messages', never with 'prompt'.",
    );
  }
  const { calls, textCalls } = pendingCalls(initial, deriveTextCalls);
  const ids = new Set<string>();
  for (const id of [...calls.map((call) => call.id), ...textCalls.map((call) => call.id)]) {
    if (ids.has(id)) {
      throw refuse(
        `two pending tool calls share the id "${id}", so a decision or a result could not be matched to one of them.`,
      );
    }
    ids.add(id);
  }
  const approvals = new Map<string, ToolApproval>();
  for (const decision of decisions) {
    if (approvals.has(decision.toolCallId)) {
      throw refuse(`'approvals' holds two decisions for the tool call "${decision.toolCallId}".`);
    }
    if (!ids.has(decision.toolCallId)) {
      throw refuse(
        `'approvals' names the tool call "${decision.toolCallId}", which is not pending. Pending: ${[...ids].join(", ") || "none"}.`,
      );
    }
    approvals.set(decision.toolCallId, decision);
  }
  return { calls, textCalls, approvals };
}
