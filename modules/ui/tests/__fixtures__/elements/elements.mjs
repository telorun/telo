import { prepareElements } from "@telorun/ui";

const words = (text) => ({ text, context: null, lang: "und", computed: false });

// Holds elements through the one entry point every holder calls.
export const Frame = {
  async create(resource, ctx) {
    const prepareElement = async ({ roots, where }) => {
      const children = await prepareElements(resource.children, { at: "/children", roots, where: `${where}.children` }, ctx);
      return {
        perRequest: children.perRequest,
        headerReads: children.headerReads,
        assets: children.assets,
        async deliver(bindings, context) {
          const label = { type: "badge", text: words(children.perRequest ? "per request" : "once"), size: null, fill: false };
          return { type: "stack", press: null, fill: false, children: [label, ...(await children.deliver(bindings, context))] };
        },
      };
    };
    return {
      prepareElement,
      async invoke({ request, roots }, context) {
        const { deliver, assets, perRequest } = await prepareElement({ roots: roots ?? {}, where: `Kit.Frame '${resource.metadata.name}'` });
        const node = await deliver({ request: request ?? null }, context);
        return { node, assets, delivery: perRequest ? "dynamic" : "static" };
      },
    };
  },
};

export const Rating = {
  async create(resource) {
    return {
      invoke: async () => ({ node: { type: "value", value: resource.score, labels: [], style: "strong", fill: false }, assets: [] }),
    };
  },
};

export const Meter = {
  async create(_resource, ctx) {
    let count = 0;
    return {
      invoke: async () => {
        await ctx.setStatus({ count: ++count });
        return {};
      },
    };
  },
};

export const Tally = {
  async create() {
    let calls = 0;
    return {
      invoke: async () => ({ node: { type: "text", text: words(`called ${++calls}`), fill: false }, assets: [] }),
    };
  },
};
