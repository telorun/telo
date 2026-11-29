export const Holder = {
  async create(resource) {
    return { provide: async () => resource.node };
  },
};
