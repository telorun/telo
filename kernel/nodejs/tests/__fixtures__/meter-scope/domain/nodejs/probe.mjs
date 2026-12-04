export const probe = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    const own = ctx.controllerMeter.createCounter("acme.scope.own");
    return {
      invoke() {
        own.add(1);
        return null;
      },
    };
  },
};
