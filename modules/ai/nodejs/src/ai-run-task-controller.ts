import type { InvokeContext, ResourceInstance } from "@telorun/sdk";
import { isTaskRunner, notATaskRunner, type TaskRunner } from "./background-tasks.js";
import type { EndedTask, RunningTask } from "./types.js";

/**
 * Ai.RunTask — runs a task a streaming agent handed to the caller holding its
 * tasks: dispatches the tool the task's call names, through the agent's own tool
 * set, and answers the same task ended.
 */
interface AiRunTaskResource {
  metadata: { name: string; module?: string };
  agent: TaskRunner;
}

interface AiRunTaskInputs {
  task: RunningTask;
  context?: Record<string, unknown>;
}

class AiRunTask implements ResourceInstance<AiRunTaskInputs, EndedTask> {
  constructor(private readonly resource: AiRunTaskResource) {}

  async invoke({ task, context }: AiRunTaskInputs, ctx?: InvokeContext): Promise<EndedTask> {
    const agent: unknown = this.resource.agent;
    if (!isTaskRunner(agent)) throw notATaskRunner(`Ai.RunTask "${this.resource.metadata.name}"`);
    return agent.runTask(task, context ?? {}, ctx);
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: AiRunTaskResource): Promise<AiRunTask> {
  return new AiRunTask(resource);
}
