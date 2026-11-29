// Provides the body it was created with, as the kernel handed it over.
export const Card = {
  async create(resource) {
    return { provide: async () => resource.body };
  },
};

export const Read = {
  async create(resource) {
    return { invoke: () => resource.source.provide() };
  },
};
