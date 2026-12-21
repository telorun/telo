import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { BoundQueueOperation, type OperationResource } from "./queue-operation.js";
import type { QueueStats } from "./queue-store-contract.js";

interface StatsInput {
  idPrefix?: string;
  limit?: number | bigint;
}

/** Queue.Stats — the store's counts, as it reports them. */
class QueueStatsOperation implements ResourceInstance<StatsInput, QueueStats> {
  constructor(private readonly bound: BoundQueueOperation) {}

  async invoke(inputs: StatsInput, invokeCtx?: InvokeContext): Promise<QueueStats> {
    const store = this.bound.store;
    const request = {
      ...(inputs.idPrefix === undefined ? {} : { idPrefix: inputs.idPrefix }),
      ...(inputs.limit === undefined ? {} : { limit: Number(inputs.limit) }),
    };
    const stats = await this.bound.call(() => store.stats(request, invokeCtx));
    return {
      pending: stats.pending,
      scheduled: stats.scheduled,
      running: stats.running,
      dead: stats.dead,
      oldestPendingAge: stats.oldestPendingAge,
      exact: stats.exact,
    };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(
  resource: OperationResource,
  ctx: ResourceContext,
): Promise<QueueStatsOperation> {
  return new QueueStatsOperation(new BoundQueueOperation("Queue.Stats", resource, ctx));
}
