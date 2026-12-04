// `Probe` keeps what its context answers for the derived shape, by name and at
// its own `model` slot.
export const Probe = {
  create: (resource, ctx) => ({
    looked: ctx.lookupSchema("telo:DerivedShapeApp/Recorded"),
    atModel: ctx.resolveSynthesizedSchema("/model"),
    invoke: async () => null,
  }),
};
