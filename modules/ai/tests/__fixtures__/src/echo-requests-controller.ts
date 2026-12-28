import type { ResourceInstance } from "@telorun/sdk";
import type { EchoRequest } from "./echo-base.js";

/** What an echo model was asked so far, read off the held instance. */
interface EchoRequestsResource {
  metadata: { name: string; module?: string };
  model: { requests: EchoRequest[] };
}

class EchoRequests implements ResourceInstance<unknown, { requests: EchoRequest[] }> {
  constructor(private readonly resource: EchoRequestsResource) {}

  async invoke(): Promise<{ requests: EchoRequest[] }> {
    return { requests: [...this.resource.model.requests] };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: EchoRequestsResource): Promise<EchoRequests> {
  return new EchoRequests(resource);
}
