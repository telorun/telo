import type { InvokeContext, ResourceContext } from "@telorun/sdk";

export const While = {
  async create(resource: { ask: unknown }, ctx: ResourceContext) {
    const ask = ctx.ensureKindRef(resource.ask);
    return {
      async invoke(_: unknown, invokeCtx?: InvokeContext) {
        let ticks = 0;
        let asking = true;
        const tick = () => {
          if (!asking) return;
          ticks++;
          ctx.clock.schedule(1, tick);
        };
        ctx.clock.schedule(1, tick);
        try {
          await ctx.invoke(ask.kind, ask.name, {}, { holderInputs: { principal: null }, ctx: invokeCtx });
        } finally {
          asking = false;
        }
        return { ticks };
      },
      snapshot: () => ({}),
    };
  },
};
