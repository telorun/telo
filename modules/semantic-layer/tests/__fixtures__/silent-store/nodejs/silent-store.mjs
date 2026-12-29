export const Store = {
  create: async ({ silent }) => {
    const answer = (call, value) => (silent.includes(call) ? new Promise(() => {}) : Promise.resolve(value));
    return {
      get: () => answer("get", { state: "miss", value: null, age: null }),
      set: () => answer("set"),
      delete: async () => {},
      increment: async (_, delta) => delta,
    };
  },
};
