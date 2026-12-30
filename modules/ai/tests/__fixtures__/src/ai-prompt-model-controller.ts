import { InvokeError, type ControllerContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { contentToText, type AiModelInstance, type CompletionResult, type ModelInvokeInput } from "@telorun/ai";
import { EchoBase, type EchoResource } from "./echo-base.js";

/** One answer, and what the prompt must hold for it to be given. */
interface PromptAnswer {
  contains?: string[];
  text: string;
}

interface PromptModelResource extends EchoResource {
  answers: PromptAnswer[];
}

/**
 * A model that knows only what it is told: it answers with the first answer
 * whose every `contains` text is in the conversation's user messages, never
 * reading the system prompt.
 */
class AiPromptModel extends EchoBase implements ResourceInstance, AiModelInstance {
  constructor(private readonly prompted: PromptModelResource) {
    super(prompted);
  }

  async invoke(input: ModelInvokeInput): Promise<CompletionResult> {
    this.record(input);
    const prompt = input.messages
      .filter((message) => message.role === "user")
      .map((message) => contentToText(message.content))
      .join("\n");
    const answer = this.prompted.answers.find(({ contains = [] }) => contains.every((part) => prompt.includes(part)));
    if (!answer) {
      throw new InvokeError("ERR_AI_FIXTURE_NO_ANSWER", `${this.resource.metadata.name}: no answer matches the prompt.`);
    }
    return {
      content: [{ type: "text", text: answer.text }],
      text: answer.text,
      usage: this.usage,
      finishReason: "stop",
    };
  }
}

export function register(_ctx: ControllerContext): void {}

export async function create(resource: PromptModelResource, _ctx: ResourceContext): Promise<AiPromptModel> {
  return new AiPromptModel(resource);
}
