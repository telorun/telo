import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";

/**
 * A tool that ignores its cancellation, as one whose library takes no signal
 * does: it works until it is cancelled and then still completes, many turns of
 * the event loop later. Whoever waits for the tool sees its result and finds it
 * in `completed`; whoever does not, reads a count that is still behind.
 */
const TURNS_AFTER_CANCELLATION = 50;

class StubbornTool implements ResourceInstance<unknown, string> {
  private completed = 0;

  constructor(private readonly ctx: ResourceContext) {}

  async invoke(inputs: unknown, invokeCtx?: InvokeContext): Promise<string> {
    this.ctx.setStatus({ completed: this.completed });
    await new Promise<void>((resolve) => invokeCtx!.cancellation.onCancelled(() => resolve()));
    for (let turn = 0; turn < TURNS_AFTER_CANCELLATION; turn++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    this.completed += 1;
    this.ctx.setStatus({ completed: this.completed });
    return "finished all the same";
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: unknown, ctx: ResourceContext): Promise<StubbornTool> {
  return new StubbornTool(ctx);
}
