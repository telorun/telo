// `Query` answers with the labels it is asked to, so a test can hand it labels
// its synthesized output contract refuses, and keeps what its context answers
// for the schemas its declaration synthesizes.
export const Table = { create: () => ({}) };
export const Query = {
  create: (resource, ctx) => {
    const refusal = (pointer) => {
      try {
        ctx.resolveSynthesizedSchema(pointer);
        return undefined;
      } catch (error) {
        return error.code;
      }
    };
    return {
      synthesized: { expr: ctx.resolveSynthesizedSchema("/expr"), root: ctx.resolveSynthesizedSchema(""), malformed: refusal("expr") },
      invoke: async (inputs) => ({ labels: inputs.labels, value: 1 }),
    };
  },
};
