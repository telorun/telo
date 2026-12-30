import { InvokeError } from "@telorun/sdk";

/** Settled once a `crashOnCancel` call's failure has reached the server. */
let crashed;
const afterCrash = new Promise((resolve) => (crashed = resolve));

export const handler = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return {
      invoke: async (_inputs, context) => {
        if (resource.does === "crash") {
          throw new TypeError("Cannot read properties of undefined (reading 'amount')");
        }
        if (resource.does === "succeedAfterCrash") {
          await afterCrash;
          return {};
        }
        // A code its kind declares nowhere, so no list can be required to claim it.
        if (resource.does === "refuse") {
          throw new InvokeError("ERR_WAREHOUSE_DOWN", "the warehouse refused");
        }
        const cancelled = new Promise((resolve) => context.cancellation.onCancelled(resolve));
        if (resource.does === "crashOnCancel") {
          ctx.log.info("waiting to be cancelled");
          await cancelled;
          setImmediate(crashed);
          throw new TypeError("Cannot read properties of undefined (reading 'amount')");
        }
        await cancelled;
        return {};
      },
    };
  },
};
