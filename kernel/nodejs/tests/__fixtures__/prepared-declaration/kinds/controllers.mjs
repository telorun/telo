// An evaluator keeps its context where the test reads it, so the test can
// prepare stored rules as that evaluator would.
export const Source = { create: () => ({ invoke: async (inputs) => inputs }) };
export const Board = { create: () => ({}) };
export const Rule = { create: () => ({ invoke: async () => null }) };
export const Evaluator = {
  create: (resource, ctx) => {
    globalThis.__preparedCallers ??= {};
    globalThis.__preparedCallers[resource.label] = ctx;
    // A test preparing while the caller runs (a scope member lives only then) hooks its label.
    const hook = globalThis.__preparedWhileInvoked?.[resource.label];
    return {
      invoke: async () => {
        if (hook) await hook(ctx);
        return null;
      },
    };
  },
};
