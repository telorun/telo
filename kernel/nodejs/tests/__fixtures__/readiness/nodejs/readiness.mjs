export const gate = {
  schema: { type: "object", additionalProperties: true },
  async create() {
    return {
      async run() {
        await globalThis.__readinessGate;
      },
    };
  },
};

export const drain = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return {
      run() {
        return ctx.effect("hold", async () => ({
          result: undefined,
          inverse: async () => {
            const release = ctx.acquireHold("drain");
            release();
            await globalThis.__readinessDrain;
          },
        }));
      },
    };
  },
};
