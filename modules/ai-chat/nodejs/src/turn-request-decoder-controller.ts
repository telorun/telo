import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import { isChatEndpoint } from "./conversation-controller.js";

interface DecoderResource {
  metadata: { name: string; module?: string };
  conversation?: unknown;
}

/** AiChat.DecodeTurnRequest — a turn request as a client sends it, its message
 *  context read as the values the conversation's type names. */
class TurnRequestDecoder implements ResourceInstance {
  constructor(
    private readonly resource: DecoderResource,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (request.messageContext === undefined) return request;
    const endpoint = this.ctx.resolveRef(
      this.resource.conversation,
      isChatEndpoint,
      () => `AiChat.DecodeTurnRequest "${this.resource.metadata.name}": 'conversation'`,
      "AiChat.Conversation",
    );
    return { ...request, messageContext: endpoint.readMessageContext(request.messageContext) };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: DecoderResource, ctx: ResourceContext): Promise<TurnRequestDecoder> {
  return new TurnRequestDecoder(resource, ctx);
}
