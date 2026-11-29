export const Note = {
  async create(resource) {
    return { provide: async () => resource.text };
  },
};
