// The holder invokes its source and hands the output to its verifier, whose
// bound input contract refuses one of the wrong type.
const isInvocable = (candidate) => typeof candidate?.invoke === "function";

const live = (value, slot, ctx) =>
  isInvocable(value) ? value : ctx.resolveRef(value, isInvocable, () => `'${slot}'`, "Telo.Invocable");

export const Count = {
  async create() {
    return { invoke: async () => 7 };
  },
};

export const Verifier = {
  async create() {
    return { invoke: async (inputs) => inputs };
  },
};

export const Holder = {
  async create(resource, ctx) {
    return {
      invoke: async () => {
        const output = await live(resource.source, "source", ctx).invoke({});
        return live(resource.verifier, "verifier", ctx).invoke({ presentation: output });
      },
    };
  },
};
