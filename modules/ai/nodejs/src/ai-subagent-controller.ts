import type { ResourceInstance } from "@telorun/sdk";
import type { AiSubagentInstance, SubagentSettings } from "./subagent-config.js";
import { checkChildrenReachable } from "./subagent-tools.js";

/**
 * Ai.Subagent — a named subagent, held by the agents and subagents that list it.
 * It runs nothing itself: the agent whose model starts it reads its settings and
 * supplies the rest.
 */
interface AiSubagentResource extends SubagentSettings {
  metadata: { name: string; module?: string };
}

class AiSubagent implements ResourceInstance, AiSubagentInstance {
  constructor(private readonly resource: AiSubagentResource) {
    checkChildrenReachable(resource, `Ai.Subagent "${resource.metadata.name}"`);
  }

  subagentSettings(): SubagentSettings {
    return this.resource;
  }

  snapshot(): Record<string, unknown> {
    const { description, maxSteps } = this.resource;
    return { description, ...(maxSteps === undefined ? {} : { maxSteps }) };
  }
}

export function register(): void {}

export async function create(resource: AiSubagentResource): Promise<AiSubagent> {
  return new AiSubagent(resource);
}
