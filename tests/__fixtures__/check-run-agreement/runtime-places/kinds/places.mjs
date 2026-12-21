// Each controller reads the evaluated fields as they arrive and evaluates the
// per-occasion `text` itself.
const text = (value, ctx) => ctx.expandValue(value, { message: "m" });

export const Hook = {
  async create(resource, ctx) {
    return {
      async init() {
        await ctx.setStatus({ label: resource.onFailure.label, text: text(resource.onFailure.text, ctx) });
      },
    };
  },
};

export const Call = {
  async create(resource, ctx) {
    return {
      async invoke() {
        return { label: resource.settings.label, text: text(resource.settings.text, ctx) };
      },
    };
  },
};
