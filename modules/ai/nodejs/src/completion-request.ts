import { InvokeError } from "@telorun/sdk";
import type { Message, SystemPrompt } from "./types.js";

/** What a text-completion consumer's call carries. */
export interface CompletionInputs {
  prompt?: string;
  messages?: Message[];
  system?: SystemPrompt;
  options?: Record<string, unknown>;
  /** Caller data the resolver's mappings read; never sent to the model. */
  context?: Record<string, unknown>;
}

const VALID_ROLES = new Set(["system", "user", "assistant"]);

/**
 * The messages and merged options one call sends, shared by the consumers that
 * take `Ai.Text`'s inputs: exactly one of `prompt` / `messages`, the system
 * prompt (the call's over the resource's, over an inline system message), and
 * options shallow-merged resource → call.
 */
export function completionRequest(
  label: string,
  inputs: CompletionInputs,
  resource: { system?: SystemPrompt; options?: Record<string, unknown> },
): { messages: Message[]; options: Record<string, unknown> } {
  const hasPrompt = typeof inputs.prompt === "string";
  const hasMessages = Array.isArray(inputs.messages);

  if (hasPrompt === hasMessages) {
    throw new InvokeError(
      "ERR_INVALID_INPUT",
      hasPrompt
        ? `${label}: exactly one of 'prompt' or 'messages' may be provided, not both.`
        : `${label}: one of 'prompt' or 'messages' is required.`,
    );
  }

  const base: Message[] = hasMessages
    ? validateMessages(inputs.messages!, label)
    : [{ role: "user", content: inputs.prompt! }];

  const systemText = inputs.system ?? resource.system;
  let messages: Message[];
  if (systemText !== undefined) {
    // The call's / resource's system prompt wins over an inline system message.
    messages = [{ role: "system", content: systemText }, ...(base[0]?.role === "system" ? base.slice(1) : base)];
  } else {
    messages = base;
  }

  // A non-object (string, array, …) would throw mid-spread or silently corrupt
  // keys (`{...[1,2]}` → `{0:1,1:2}`), so it is refused first.
  if (inputs.options !== undefined && inputs.options !== null) {
    if (typeof inputs.options !== "object" || Array.isArray(inputs.options)) {
      throw new InvokeError("ERR_INVALID_INPUT", `${label}: 'options' must be an object.`);
    }
  }
  return { messages, options: { ...(resource.options ?? {}), ...(inputs.options ?? {}) } };
}

function validateMessages(messages: Message[], label: string): Message[] {
  if (messages.length === 0) {
    throw new InvokeError("ERR_INVALID_INPUT", `${label}: 'messages' must contain at least one message.`);
  }
  for (const [i, m] of messages.entries()) {
    if (!m || typeof m !== "object") {
      throw new InvokeError("ERR_INVALID_INPUT", `${label}: messages[${i}] is not an object.`);
    }
    if (typeof m.role !== "string" || !VALID_ROLES.has(m.role)) {
      throw new InvokeError(
        "ERR_INVALID_INPUT",
        `${label}: messages[${i}].role must be 'system' | 'user' | 'assistant'.`,
      );
    }
  }
  return messages;
}
