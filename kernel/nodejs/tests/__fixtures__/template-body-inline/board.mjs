export const Layer = {
  async create(resource, ctx) {
    const drawn = (row) => ({
      label: resource.label,
      at: resource.at.expression,
      size: Number(ctx.expandValue(resource.size, { row })),
    });
    return { provide: async () => undefined, drawn };
  },
};

const isLayer = (value) => typeof value?.drawn === "function";

export const Board = {
  async create(resource, ctx) {
    return {
      invoke: async ({ row }) => ({
        model: resource.model.kind,
        layers: resource.layers.map((layer) => ctx.resolveRef(layer, isLayer).drawn(row)),
      }),
    };
  },
};
