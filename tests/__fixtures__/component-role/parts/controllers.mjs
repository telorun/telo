// A string here is a field evaluated when the part was created; the per-call
// field is still an expression, evaluated by the call.
export const Badge = {
  create(resource, ctx) {
    return {
      invoke: async () => ({
        label: resource.label,
        labelAtCreation: typeof resource.label === "string",
        noteAtCall: typeof resource.note !== "string",
        note: ctx.expandValue(resource.note, {}),
      }),
    };
  },
};

export const Board = {
  create(resource, ctx) {
    const parts = resource.parts.map((part) => ctx.ensureKindRef(part));
    return {
      async invoke(inputs, invokeCtx) {
        const drawn = [];
        for (const part of parts) drawn.push(await ctx.invoke(part.kind, part.name, {}, { ctx: invokeCtx }));
        return { drawn };
      },
    };
  },
};
