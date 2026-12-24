// Each controller does what the running test answers for the resource's name.
const answer = (name, call) => globalThis[Symbol.for("telo.test.attemptAnswers")](name, call);

export const Send = {
  create: async (resource) => ({ invoke: async (inputs, ctx) => answer(resource.metadata.name, { inputs, ctx }) }),
};

/** A kind whose controller decides what becomes of the call it holds. */
export const Holder = {
  create: async (resource, context) => ({
    invoke: async (inputs, ctx) => answer(resource.metadata.name, { inputs, ctx, context, to: resource.to }),
  }),
};

/** One that runs the call it holds in the zone its slot opens. */
export const Zoned = {
  create: async (resource, context) => ({
    invoke: async (inputs, ctx) =>
      answer(resource.metadata.name, {
        inputs,
        ctx,
        context,
        to: resource.to,
        body: () => context.withZone("to", (zone) => resource.to.invoke({}, zone), ctx),
      }),
  }),
};

export const Db = { create: async () => ({}) };

export const Ship = {
  create: async (resource, context) => ({
    run: async (ctx) => context.effect("ship", async () => ({ result: await answer(resource.metadata.name, { ctx }) })),
  }),
};
