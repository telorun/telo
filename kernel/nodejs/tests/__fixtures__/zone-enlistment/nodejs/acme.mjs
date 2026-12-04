// Controllers for the zone-enlistment fixture. None names a kind or a
// connection: a zone's keys come from the annotations alone.

function provider() {
  return {
    schema: { type: "object", additionalProperties: true },
    async create() {
      return {
        async init() {},
        async provide() {
          return {};
        },
        snapshot() {
          return {};
        },
      };
    },
  };
}

export const connection = provider();
export const store = provider();
export const ledger = provider();
export const loop = provider();
export const plain = provider();

const names = (entry) => ({
  zone: entry.kind,
  provider: entry.provider.ref.name,
  keys: (entry.keys ?? []).map((key) => key.ref.name),
});

/** Opens its own zone, keyed on `/target`, around the body. */
export const change = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return {
      async init() {},
      async invoke(inputs) {
        return ctx.withZone("steps", (zoneCtx) =>
          ctx.invokeResolved("", "steps", resource.steps, inputs ?? {}, zoneCtx),
        );
      },
      snapshot() {
        return {};
      },
    };
  },
};

/** The ambient zones keyed on the resource it holds. */
export const probe = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return {
      async init() {},
      async invoke(inputs, invokeCtx) {
        return { zones: ctx.zonesFor(resource.target, invokeCtx).map(names) };
      },
      snapshot() {
        return {};
      },
    };
  },
};

/** A kindless requirement at the schema root. */
export const writer = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return {
      async init() {},
      async invoke(inputs, invokeCtx) {
        return names(ctx.requireZone(invokeCtx));
      },
      snapshot() {
        return {};
      },
    };
  },
};
