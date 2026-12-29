const file = "data:text/javascript,export const dots = () => [];";

export const Mark = {
  create: async ({ abi, export: name }) => ({
    provide: async () => ({ file, siblings: [], digest: "0", abi, export: name, props: { type: "object" } }),
  }),
};
