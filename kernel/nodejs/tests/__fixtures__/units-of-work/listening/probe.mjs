export const probe = {
  schema: { type: "object", additionalProperties: true },
  async create(_resource, ctx) {
    return { ctx, invoke: (work, context) => work(ctx, context) };
  },
};

export const server = {
  schema: { type: "object", additionalProperties: true },
  async create(_resource, ctx) {
    return { ctx, run: async (context) => void ctx.log.info("server started", { ownUnit: context.unit ?? null }) };
  },
};
