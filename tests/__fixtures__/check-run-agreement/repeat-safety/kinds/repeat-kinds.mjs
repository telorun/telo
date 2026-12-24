export const Charge = {
  async create() {
    return { async invoke() { return {}; } };
  },
};

export const Send = Charge;

export const Hold = {
  async create(resource, ctx) {
    return {
      async invoke(inputs, invokeCtx) {
        return ctx.invokeResolved("", "steps", resource.steps, inputs ?? {}, invokeCtx);
      },
    };
  },
};

export const Till = {
  async create() {
    return { provide: () => ({}), snapshot: () => ({}) };
  },
};

export const Consumer = {
  async create(resource, ctx) {
    return {
      async invoke(_inputs, invokeCtx) {
        return ctx.invokeResolved("", "invoke", resource.invoke, resource.inputs ?? {}, invokeCtx);
      },
    };
  },
};

export const Once = {
  async create(resource, ctx) {
    return {
      async invoke(inputs, invokeCtx) {
        return ctx.invokeResolved("", "invoke", resource.invoke, inputs.inputs ?? {}, invokeCtx);
      },
    };
  },
};
