// A group calls each part it holds and answers what it said beside the kind the
// part's contract names, read from the group's own slot as the group initializes.
export const Leaf = { create: ({ text }) => ({ snapshot: () => ({ text }), invoke: async () => text }) };
export const Group = {
  create: ({ parts }, ctx) => {
    let kinds;
    return {
      init: () => {
        kinds = parts.map((_, i) => ctx.resolveContract(`/parts/${i}`).kind.split(".").pop());
      },
      invoke: async () => {
        const said = [];
        for (const [i, part] of parts.entries()) {
          said.push({ kind: kinds[i], said: await ctx.resolveRef(part, (each) => typeof each?.invoke === "function", `part ${i}`, "Acme.Part").invoke({}) });
        }
        return said;
      },
    };
  },
};
