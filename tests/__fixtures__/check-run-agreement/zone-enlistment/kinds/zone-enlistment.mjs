export const Store = {
  async create() {
    return {};
  },
};

export const Change = {
  async create(resource, ctx) {
    return {
      async invoke(inputs) {
        return ctx.withZone("steps", (zoneCtx) =>
          ctx.invokeResolved("", "steps", resource.steps, inputs ?? {}, zoneCtx),
        );
      },
    };
  },
};

export const Writer = {
  async create(resource, ctx) {
    return {
      async invoke(inputs, invokeCtx) {
        ctx.requireZone(invokeCtx);
        return {};
      },
    };
  },
};
