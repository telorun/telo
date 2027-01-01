import type {
  ControllerContext,
  InvokeContext,
  ResourceContext,
  ResourceInstance,
} from "@telorun/sdk";
import { InvokeError } from "@telorun/sdk";
import { completionRequest, type CompletionInputs } from "./completion-request.js";
import { ContentResolution, type ContentResolverConfig } from "./content-resolution.js";
import { logCompletion } from "./completion-log.js";
import { AnswerCheck, answerShape, type AnswerShape } from "./structured-answer.js";
import { addUsage, tokenCounts, withTokenQuantity } from "./usage.js";
import type {
  AiModelInstance,
  CompletionResult,
  FinishReason,
  Message,
  SystemPrompt,
  Usage,
} from "./types.js";

interface AiStructuredOutputResource {
  metadata: { name: string; module?: string };
  model: AiModelInstance;
  /** A `Telo.Type` slot: a live shape, a reference, or a schema written in place. */
  schema?: unknown;
  system?: SystemPrompt;
  options?: Record<string, unknown>;
  resolver?: ContentResolverConfig;
  repairs?: number;
}

interface StructuredOutputResult {
  object: unknown;
  usage: Usage;
  finishReason: FinishReason;
  attempts: number;
}

/**
 * Ai.StructuredOutput — a model answer returned as a validated, typed object.
 *
 * The model is asked natively (`responseFormat`, the schema as plain JSON
 * Schema); the answer is parsed and validated here against the full schema, so
 * validation lives once, in the consumer. An invalid answer is sent back with the
 * issues up to `repairs` times. What the model throws escapes unchanged.
 */
class AiStructuredOutput implements ResourceInstance<CompletionInputs, StructuredOutputResult> {
  private readonly label: string;

  constructor(
    private readonly resource: AiStructuredOutputResource,
    private readonly ctx: ResourceContext,
    private readonly shape: AnswerShape,
  ) {
    this.label = `Ai.StructuredOutput "${resource.metadata.name}"`;
  }

  async invoke(inputs: CompletionInputs = {}, ctx?: InvokeContext): Promise<StructuredOutputResult> {
    const { messages, options } = completionRequest(this.label, inputs, this.resource);
    const model = this.resource.model;
    if (!model || typeof model.invoke !== "function") {
      throw new InvokeError(
        "ERR_INVALID_REFERENCE",
        `${this.label}: 'model' is not a live Ai.Model instance — check that Phase 5 injection ran and the referenced resource exists.`,
      );
    }
    const conversation: Message[] = await new ContentResolution(
      this.resource.resolver,
      this.ctx,
      this.label,
      inputs.context ?? {},
      ctx,
    ).messages(messages);

    const total: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    const check = new AnswerCheck(this.shape, this.resource.repairs, `${this.label}: `);
    for (;;) {
      const result: CompletionResult = await model.invoke(
        { messages: conversation, options, responseFormat: check.responseFormat },
        ctx,
      );
      addUsage(total, tokenCounts(result.usage));

      const verdict = check.judge(result);
      if (verdict.valid) {
        const usage = withTokenQuantity(total);
        logCompletion(this.ctx.log, "Structured output finished", usage, result.finishReason);
        return { object: verdict.value, usage, finishReason: result.finishReason, attempts: verdict.attempts };
      }
      conversation.push(
        { role: "assistant", content: result.text },
        { role: "user", content: verdict.correction },
      );
    }
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(
  resource: AiStructuredOutputResource,
  ctx: ResourceContext,
): Promise<AiStructuredOutput> {
  const label = `Ai.StructuredOutput "${resource.metadata.name}"`;
  return new AiStructuredOutput(resource, ctx, answerShape(resource.schema, ctx, label, "schema"));
}
