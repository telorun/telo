import { deriveContext, resolveInvocableDispatcher } from "@telorun/sdk";

const isCounter = (value) => typeof value?.increment === "function";
const isObservedStore = (value) => typeof value?.onceIncremented === "function";

/** The given store, telling a listener once when its next increment has taken effect. */
export const ObservedStore = {
  create: async (resource, ctx) => {
    const store = () => ctx.resolveRef(resource.store, isCounter, () => "ObservedStore: 'store'", "Cache.Store");
    let listener;
    return {
      onceIncremented: (listen) => (listener = listen),
      get: (...args) => store().get(...args),
      set: (...args) => store().set(...args),
      delete: (...args) => store().delete(...args),
      async increment(...args) {
        const total = await store().increment(...args);
        listener?.();
        listener = undefined;
        return total;
      },
      snapshot: () => ({}),
    };
  },
};

export const Outcome = {
  create: async (resource, ctx) => {
    const call = resolveInvocableDispatcher(resource.invoke, ctx, () => "Outcome");
    return {
      async invoke(inputs, invokeCtx) {
        let callCtx = invokeCtx;
        if (resource.cancelOnCharge) {
          const source = ctx.createCancellationSource();
          callCtx = deriveContext(invokeCtx, { cancellation: source.token });
          ctx
            .resolveRef(resource.cancelOnCharge, isObservedStore, () => "Outcome: 'cancelOnCharge'", "CaughtCall.ObservedStore")
            .onceIncremented(() => source.cancel("the caller went away"));
        }
        try {
          await call(inputs, callCtx);
          return { code: null, message: "", causeCode: null };
        } catch (error) {
          return { code: error.code, message: error.message, causeCode: error.cause?.code ?? null };
        }
      },
    };
  },
};
