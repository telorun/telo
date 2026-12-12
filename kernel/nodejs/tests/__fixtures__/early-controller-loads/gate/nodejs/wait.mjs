// The board is the test's: it resolves `firstLoad` when a fixture controller module loads.
const board = globalThis[Symbol.for("telo.tests.earlyControllerLoads")];

export const Wait = {
  async create() {
    await board.firstLoad;
    return { invoke: async () => null };
  },
};
