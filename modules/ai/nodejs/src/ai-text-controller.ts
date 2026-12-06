import type {
  ControllerContext,
  InvokeContext,
  ResourceContext,
  ResourceInstance,
} from "@telorun/sdk";
import { ContentResolution, type ContentResolverConfig } from "./content-resolution.js";
import { InvokeError } from "@telorun/sdk";
import { completionRequest, type CompletionInputs } from "./completion-request.js";
import { logCompletion } from "./completion-log.js";
import { tokenCounts, withTokenQuantity } from "./usage.js";
import type { AiModelInstance, FinishReason, SystemPrompt, Usage } from "./types.js";

/**
 * Shape of the Ai.Text manifest after Phase 5 ref injection.
 * `model` is replaced in-place with the live `AiModelInstance` returned by the
 * referenced provider's controller.
 */
interface AiTextResource {
  metadata: { name: string; module?: string };
  model: AiModelInstance;
  system?: SystemPrompt;
  options?: Record<string, unknown>;
  resolver?: ContentResolverConfig;
}

type AiTextInputs = CompletionInputs;

/** What Ai.Text answers with — narrower than the model's own result, because
 *  this kind is the TEXT operation: the parts, the tool calls and the provider
 *  state are the model's contract, not this one's. */
interface AiTextResult {
  text: string;
  usage: Usage;
  finishReason: FinishReason;
}

class AiText implements ResourceInstance<AiTextInputs, AiTextResult> {
  constructor(
    private readonly resource: AiTextResource,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(inputs: AiTextInputs = {}, ctx?: InvokeContext): Promise<AiTextResult> {
    const name = this.resource.metadata.name;
    const { messages, options: mergedOptions } = completionRequest(
      `Ai.Text "${name}"`,
      inputs,
      this.resource,
    );

    // Delegate to the injected provider instance.
    const model = this.resource.model;
    if (!model || typeof model.invoke !== "function") {
      throw new InvokeError(
        "ERR_INVALID_REFERENCE",
        `Ai.Text "${name}": 'model' is not a live Ai.Model instance — check that Phase 5 injection ran and the referenced resource exists.`,
      );
    }
    // The kernel binds `invoke` and AJV-checks both directions at dispatch, so
    // the result arrives already held to `Ai.Model`'s declared outputType —
    // which is why the hand-rolled result validation that used to stand here is
    // gone rather than merely moved. Cancellation rides the InvokeContext.
    // Referenced content is resolved for this call only: the model is sent the
    // resolver's answers, and nothing the caller wrote is changed.
    const sent = await new ContentResolution(
      this.resource.resolver,
      this.ctx,
      `Ai.Text "${name}"`,
      inputs.context ?? {},
      ctx,
    ).messages(messages);
    const result = await model.invoke({ messages: sent, options: mergedOptions }, ctx);

    // Stamp the provider-neutral half of usage here rather than asking every
    // provider for it — the token triple already carries the answer, and doing it
    // in the operation keeps existing providers unchanged.
    const usage = withTokenQuantity(tokenCounts(result.usage));
    logCompletion(this.ctx.log, "Completion finished", usage, result.finishReason);
    // This kind's own contract is narrower than the model's: it answers with
    // text, so the parts, the tool calls and the provider state stop here.
    return { text: result.text, usage, finishReason: result.finishReason };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(_ctx: ControllerContext): void {}

export async function create(
  resource: AiTextResource,
  ctx: ResourceContext,
): Promise<AiText> {
  return new AiText(resource, ctx);
}

