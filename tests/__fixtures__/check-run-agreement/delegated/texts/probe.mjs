// Provides nothing: the fixture is about what is refused before it is created.
export const Card = {
  async create() {
    return { provide: async () => ({}) };
  },
};
