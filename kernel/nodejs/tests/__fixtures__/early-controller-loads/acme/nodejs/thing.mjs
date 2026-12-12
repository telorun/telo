globalThis[Symbol.for("telo.tests.earlyControllerLoads")].loaded("Acme");

export const Thing = {
  async create() {
    return { invoke: async () => null };
  },
};
