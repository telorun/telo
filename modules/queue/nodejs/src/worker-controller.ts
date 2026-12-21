import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import { ConsumerDelivery, type ConsumerResource } from "./consumer-delivery.js";
import { WorkerLoop } from "./worker-loop.js";

/**
 * Queue.Worker — a Service: `init()` reads its configuration and touches
 * nothing; `run()` takes a kernel hold and starts the delivery loop, and
 * returns what stops it — claiming ends, in-flight deliveries get
 * `shutdownGrace` to finish and are then cancelled and handed back.
 */
class QueueWorker implements ResourceInstance {
  private readonly label: string;
  private readonly delivery: ConsumerDelivery;

  constructor(
    private readonly resource: ConsumerResource,
    private readonly ctx: ResourceContext,
  ) {
    this.label = `Queue.Worker "${resource.metadata.name}"`;
    this.delivery = new ConsumerDelivery(this.label, resource, ctx);
  }

  run() {
    return this.ctx
      .effect("kernel hold", async () => ({
        result: undefined,
        inverse: this.ctx.acquireHold(`queue worker ${this.resource.metadata.name}`),
      }))
      .effect("delivery loop", async () => {
        const loop = new WorkerLoop(this.label, this.delivery.policy, this.delivery.host(), {
          idPrefix: this.resource.idPrefix,
        });
        loop.start();
        return { result: undefined, inverse: () => loop.stop() };
      });
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: ConsumerResource, ctx: ResourceContext): Promise<QueueWorker> {
  return new QueueWorker(resource, ctx);
}
