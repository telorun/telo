import { navigationFor, preparedNavigation } from "@telorun/ui";

const words = (text) => ({ text, context: null, lang: "und", computed: false });

// A heading over a column, the tree prepared and delivered as `ui`'s own
// navigation panes do: its entries read the request of the page placing it, so
// it is prepared once and delivered per request.
export const Links = {
  async create(resource, ctx) {
    const owner = `Help.Links '${resource.metadata.name}'`;
    const prepareElement = async () => {
      const navigation = await preparedNavigation(resource.navigation, ctx, owner);
      return {
        perRequest: navigation.entries.perRequest,
        headerReads: navigation.entries.headerReads,
        assets: navigation.assets,
        deliver: async ({ request }, context) => {
          const { items } = await navigationFor(navigation, request, ctx, owner, context);
          return {
            type: "stack",
            press: null,
            fill: false,
            children: [
              { type: "text", text: resource.heading, style: "subheading", fill: false },
              { type: "navigation-column", navigation: { items }, state: null, size: null, fill: false },
            ],
          };
        },
      };
    };
    return {
      prepareElement,
      async invoke({ request }, context) {
        const { deliver, assets } = await prepareElement();
        return { node: await deliver({ request: request ?? null }, context), assets };
      },
    };
  },
};

// Says how many times it was invoked, and whether it was handed a request.
export const Counter = {
  async create() {
    let invoked = 0;
    return {
      async invoke({ request }) {
        invoked += 1;
        return { node: { type: "text", text: words(`invoked ${invoked}${request ? " for a request" : ""}`), fill: false } };
      },
    };
  },
};
