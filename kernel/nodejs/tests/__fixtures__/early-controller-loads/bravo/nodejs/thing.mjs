globalThis[Symbol.for("telo.tests.earlyControllerLoads")].loaded("Bravo");

export const Thing = {
  async create() {
    return { invoke: async () => null };
  },
};
