import { InvokeError } from "@telorun/sdk";
import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { acceptedByModel } from "./accepted-content.js";
import { foldStream } from "./stream-fold.js";
import type { AiModelStreamInstance, CompletionResult, ModelInvokeInput, Usage } from "./types.js";

interface AiBufferedResource {
  metadata: { name: string; module?: string };
  model: AiModelStreamInstance;
}

const NO_USAGE: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

/**
 * Ai.Buffered — a streaming model presented as a buffered one. It drives the
 * stream and folds every part into one answer; what the streaming model throws
 * is what this throws, since the fold catches nothing.
 */
class AiBuffered implements ResourceInstance<ModelInvokeInput, CompletionResult> {
  constructor(private readonly resource: AiBufferedResource) {}

  async invoke(input: ModelInvokeInput, ctx?: InvokeContext): Promise<CompletionResult> {
    const model = this.resource.model;
    if (!model || typeof model.invoke !== "function") {
      throw new InvokeError(
        "ERR_INVALID_REFERENCE",
        `Ai.Buffered "${this.resource.metadata.name}": 'model' is not a live Ai.ModelStream instance.`,
      );
    }
    const { output } = await model.invoke(input, ctx);
    const { text, content, toolCalls, providerState, finish } = await foldStream(output);
    // `finish` is the only terminator and exactly one exists by contract; a
    // provider that ends without one is read as an answer that stopped for no stated reason.
    return {
      text,
      content,
      usage: finish?.usage ?? NO_USAGE,
      finishReason: finish?.finishReason ?? "other",
      toolCalls,
      providerState: providerState ?? null,
    };
  }

  snapshot(): Record<string, unknown> {
    return { accepts: acceptedByModel(this.resource.model) };
  }
}

export function register(): void {}

export async function create(
  resource: AiBufferedResource,
  _ctx: ResourceContext,
): Promise<AiBuffered> {
  return new AiBuffered(resource);
}
