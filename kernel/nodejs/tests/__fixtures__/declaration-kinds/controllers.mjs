export const Part = { create: () => ({ invoke: async () => null }) };
// The store keeps its context where the test asks as it would.
export const Store = {
  create: (resource, ctx) => {
    globalThis.__declarationKindsStore = ctx;
    return { invoke: async () => null };
  },
};
