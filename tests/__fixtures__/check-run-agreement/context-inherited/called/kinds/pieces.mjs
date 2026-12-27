// A piece evaluates its text on each call, over the request it is handed.
export const Text = {
  async create(resource, ctx) {
    return { invoke: async ({ request }) => ({ words: [ctx.expandValue(resource.text, { request: request ?? null })] }) };
  },
};

export const Row = {
  async create(resource) {
    return {
      invoke: async (inputs) => ({ words: (await Promise.all(resource.children.map((child) => child.invoke(inputs)))).flatMap(({ words }) => words) }),
    };
  },
};

// Calls its piece for the user it is invoked with.
export const Draw = {
  async create(resource) {
    return { invoke: async ({ user }) => resource.piece.invoke({ request: { user } }) };
  },
};

export const Prepare = {
  async create(resource) {
    return { invoke: async () => resource.piece.invoke({}) };
  },
};
