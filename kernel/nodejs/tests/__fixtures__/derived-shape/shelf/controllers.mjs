// `Probe` provides what its context answers at its own `model` slot; `Relay`
// answers a call with what its target provides.
export const Probe = {
  create: (resource, ctx) => {
    const atModel = ctx.resolveSynthesizedSchema("/model");
    return { provide: async () => atModel };
  },
};
export const Relay = {
  create: (resource, ctx) => ({
    invoke: async () => (await ctx.resolveRef(resource.target, (value) => typeof value?.provide === "function", () => "target", "Probe")).provide(),
  }),
};
