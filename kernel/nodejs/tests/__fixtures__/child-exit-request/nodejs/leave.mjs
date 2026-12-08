export const leave = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return {
      run() {
        ctx.requestExit(3);
      },
    };
  },
};
