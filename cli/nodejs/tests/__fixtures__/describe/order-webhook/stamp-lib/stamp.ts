export const Stamp = {
  create: async () => ({ invoke: async () => ({ at: new Date().toISOString() }) }),
};
