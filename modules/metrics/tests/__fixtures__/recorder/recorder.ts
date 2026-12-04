import type { InvokeContext, ResourceContext } from "@telorun/sdk";

export const Recorder = {
  async create(resource: { source: unknown; record: unknown }, ctx: ResourceContext) {
    const source = ctx.ensureKindRef(resource.source);
    const record = ctx.ensureKindRef(resource.record);
    return {
      async invoke(inputs: { time: unknown }, invokeCtx?: InvokeContext) {
        const { samples } = await ctx.invoke(source.kind, source.name, {}, { holderInputs: { time: inputs.time }, ctx: invokeCtx });
        return ctx.invoke(record.kind, record.name, {}, { holderInputs: { time: inputs.time, samples }, ctx: invokeCtx });
      },
      snapshot: () => ({}),
    };
  },
};
