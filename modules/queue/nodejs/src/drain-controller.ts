import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { ConsumerDelivery, type ConsumerResource } from "./consumer-delivery.js";
import { canDrain } from "./queue-store-contract.js";
import { WorkerLoop } from "./worker-loop.js";

/**
 * Queue.Drain — a Runnable: `run()` takes a kernel hold, delivers under the
 * worker's rules and returns once the store answers that no message is pending,
 * scheduled or running; a message the handler enqueued meanwhile is delivered
 * first. A cancelled run hands unfinished work back as a worker's shutdown does.
 * Everything `run()` acquires it releases before returning, so it hands back no
 * effect chain (one would not be executed when a step invokes the Runnable).
 */
class QueueDrain implements ResourceInstance {
  private readonly label: string;
  private readonly delivery: ConsumerDelivery;

  constructor(
    private readonly resource: ConsumerResource,
    private readonly ctx: ResourceContext,
  ) {
    this.label = `Queue.Drain "${resource.metadata.name}"`;
    this.delivery = new ConsumerDelivery(this.label, resource, ctx);
  }

  async run(invokeCtx?: InvokeContext): Promise<void> {
    const loop = new WorkerLoop(this.label, this.delivery.policy, this.delivery.host(canDrain), true);
    const release = this.ctx.acquireHold(`queue drain ${this.resource.metadata.name}`);
    let unsubscribe: (() => void) | undefined;
    try {
      const cancelled = new Promise<void>((resolve) => {
        unsubscribe = invokeCtx?.cancellation.onCancelled(() => resolve());
      });
      loop.start();
      await Promise.race([loop.drained, cancelled]);
      invokeCtx?.cancellation.throwIfCancelled();
    } finally {
      unsubscribe?.();
      await loop.stop();
      release();
    }
    await this.ctx.setStatus({ ...loop.counts });
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: ConsumerResource, ctx: ResourceContext): Promise<QueueDrain> {
  return new QueueDrain(resource, ctx);
}
