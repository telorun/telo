import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { ConsumerDelivery, type ConsumerResource } from "./consumer-delivery.js";
import { WorkerLoop, type DeliveryCounts } from "./worker-loop.js";

interface DrainInput {
  idPrefix?: string;
}

/**
 * Queue.Drain — an operation: `invoke()` takes a kernel hold, delivers under
 * the worker's rules and returns once the store answers that no message is
 * pending, scheduled or running; a message the handler enqueued meanwhile is
 * delivered first. With an `idPrefix` input both the claims and that question
 * cover only the ids starting with it. The call answers its own counts. A
 * cancelled call hands unfinished work back as a worker's shutdown does.
 */
class QueueDrain implements ResourceInstance<DrainInput, DeliveryCounts> {
  private readonly label: string;
  private readonly delivery: ConsumerDelivery;

  constructor(
    private readonly resource: ConsumerResource,
    private readonly ctx: ResourceContext,
  ) {
    this.label = `Queue.Drain "${resource.metadata.name}"`;
    this.delivery = new ConsumerDelivery(this.label, resource, ctx);
  }

  async invoke(inputs: DrainInput, invokeCtx?: InvokeContext): Promise<DeliveryCounts> {
    const loop = new WorkerLoop(this.label, this.delivery.policy, this.delivery.host(), {
      untilEmpty: true,
      idPrefix: inputs?.idPrefix,
    });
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
    return { ...loop.counts };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: ConsumerResource, ctx: ResourceContext): Promise<QueueDrain> {
  return new QueueDrain(resource, ctx);
}
