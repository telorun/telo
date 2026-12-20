export const Greeting = {
  create: () => ({ invoke: async ({ name }) => ({ html: `<p>Hello, ${name}</p>` }) }),
};

export const Letter = {
  create(resource, ctx) {
    const parts = resource.parts.map((part) => ctx.ensureKindRef(part));
    return {
      async invoke({ name }, invokeCtx) {
        const drawn = [];
        for (const part of parts) drawn.push((await ctx.invoke(part.kind, part.name, { name }, { ctx: invokeCtx })).html);
        return { html: drawn.join("") };
      },
    };
  },
};
