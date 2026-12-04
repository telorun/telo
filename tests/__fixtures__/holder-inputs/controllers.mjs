export const Sampler = {
  async create(resource, ctx) {
    const source = ctx.ensureKindRef(resource.source);
    return {
      async invoke(inputs, invokeCtx) {
        return ctx.invoke(source.kind, source.name, resource.inputs ?? {}, {
          holderInputs: { at: "2026-12-02T00:00:00Z" },
          ctx: invokeCtx,
        });
      },
    };
  },
};
