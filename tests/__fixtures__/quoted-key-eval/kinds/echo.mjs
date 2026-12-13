// Evaluates the dotted field when invoked; the nested one is read as written.
export const Echo = {
  async create(resource, ctx) {
    return {
      invoke: () => ({ dotted: ctx.expandValue(resource["font.body"], {}), nested: resource.font?.body ?? null }),
    };
  },
};
