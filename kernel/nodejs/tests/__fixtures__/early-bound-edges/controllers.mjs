// A resource created here keeps its context, by name, where the test asks as it
// would; `reads` is a member of its handler it looks at, `named` a resource it
// resolves by name, both while it is initialized.
export const Handler = { create: (resource) => ({ note: resource.note, invoke: async (inputs) => inputs }) };
export const Holder = {
  create: (resource, ctx) => {
    globalThis.__earlyBoundHolders ??= {};
    globalThis.__earlyBoundHolders[resource.metadata.name] = ctx;
    return {
      init: async () => {
        if (resource.reads) void resource.handler[resource.reads];
        if (resource.named) ctx.moduleContext.getInstance(resource.named);
      },
      invoke: async () => null,
    };
  },
};
export const Label = { create: () => ({}) };
export const Read = { create: () => ({ call: () => null }) };
