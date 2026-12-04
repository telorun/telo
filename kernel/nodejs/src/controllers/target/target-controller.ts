import {
  UNCANCELLABLE_CONTEXT,
  type BootTarget,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type ResourceManifest,
} from "@telorun/sdk";
import type { ResourceContextImpl } from "../../resource-context.js";

/**
 * `Telo.Target` — a startable unit naming services and tasks to start in order,
 * in the Application `targets:` grammar. A kernel built-in so a library can
 * export one unit an application boots its whole stack with. Its run starts
 * each entry through the boot path (start-once, a failing entry stopping the
 * rest) and returns once the last entry has returned; each entry keeps what its
 * own `run()` returned on its own frame, so the target itself undoes nothing.
 */
class Target implements ResourceInstance {
  constructor(
    private readonly ctx: ResourceContextImpl,
    private readonly resource: { targets?: BootTarget[] },
  ) {}

  // Read at run: Phase-5 injection places the live instances into the list.
  async run(invokeCtx?: InvokeContext): Promise<void> {
    await this.ctx.startBootEntries(
      this.resource.targets ?? [],
      invokeCtx ?? UNCANCELLABLE_CONTEXT,
    );
  }
}

export async function create(resource: ResourceManifest, ctx: ResourceContext): Promise<ResourceInstance> {
  // A built-in controller's context is the kernel's own, as `Telo.OpenUrl`'s.
  return new Target(ctx as ResourceContextImpl, resource as { targets?: BootTarget[] });
}
