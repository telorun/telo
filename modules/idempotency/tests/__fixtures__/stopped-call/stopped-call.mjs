import { DurableSuspension, resolveInvocableDispatcher } from "@telorun/sdk";

export const Suspends = {
  create: async (resource) => ({
    invoke: async () => {
      throw new DurableSuspension("run", "body", resource.metadata.name, { at: 0 });
    },
  }),
};

export const Holds = {
  create: async () => {
    let begin;
    const begun = new Promise((resolve) => (begin = resolve));
    return {
      begun,
      async invoke(_inputs, invokeCtx) {
        const { signal } = invokeCtx.cancellation;
        const stopped = new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
        begin();
        await stopped;
        invokeCtx.cancellation.throwIfCancelled();
      },
    };
  },
};

const isHeld = (value) => value?.begun instanceof Promise;

export const Outcome = {
  create: async (resource, ctx) => ({
    async invoke(inputs) {
      const source = ctx.createCancellationSource();
      try {
        const ending = resolveInvocableDispatcher(resource.invoke, ctx, () => "Outcome")(inputs, source.context);
        if (resource.cancelDuring) {
          await ctx.resolveRef(resource.cancelDuring, isHeld, () => "'cancelDuring'", "StoppedCall.Holds").begun;
          source.cancel("stopped by the test");
        }
        await ending;
        return { code: null };
      } catch (error) {
        return { code: error.code ?? null };
      } finally {
        source.dispose();
      }
    },
  }),
};
