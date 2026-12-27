// Each provides what it was created with, or what the ones it holds provide.
export const Label = {
  async create(resource) {
    return { provide: async () => ({ text: resource.text.expression, ...(resource.at ? { at: resource.at } : {}) }) };
  },
};

export const Stack = {
  async create(resource) {
    return { provide: async () => ({ children: await Promise.all(resource.children.map((child) => child.provide())) }) };
  },
};

export const Holder = {
  async create(resource) {
    return { provide: () => resource.child.provide() };
  },
};

export const Read = {
  async create(resource) {
    return { invoke: async () => ({ drawn: await resource.source.provide() }) };
  },
};
