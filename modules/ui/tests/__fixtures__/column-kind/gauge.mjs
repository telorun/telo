// Answers a value column over the property, headed by its name.
export const Gauge = {
  async create(resource) {
    return {
      async invoke({ model }) {
        const { property } = resource;
        if (!model.properties?.[property]) {
          return { problems: [{ code: "GAUGES_PROPERTY_UNKNOWN", message: `draws '${property}', which the model does not declare.` }], assets: [] };
        }
        return {
          problems: [],
          spec: {
            type: "value",
            header: { text: property, context: null, lang: "und", computed: false },
            value: { expression: `row.${property}`, chain: { root: "row", path: [property] } },
            labels: [],
          },
          assets: [],
        };
      },
    };
  },
};
