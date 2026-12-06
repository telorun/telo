// Reports how many times it has been invoked.
export const Tick = {
  async create(resource, ctx) {
    let runs = 0;
    return {
      invoke: async () => {
        runs += 1;
        await ctx.setStatus({ runs });
        return { runs };
      },
    };
  },
};

// Reports its configured value from init().
export const Reading = {
  async create(resource, ctx) {
    return {
      init: async () => {
        await ctx.setStatus({ value: resource.value });
      },
      provide: async () => resource.value,
    };
  },
};

// Reports one beat from run().
export const Pulse = {
  async create(resource, ctx) {
    return {
      run: async () => {
        await ctx.setStatus({ beats: 1 });
      },
    };
  },
};
