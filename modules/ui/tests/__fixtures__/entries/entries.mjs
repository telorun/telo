const words = (text) => ({ text, context: null, lang: "und", computed: false });
const link = (path, text) => ({
  type: "link",
  to: { type: "navigate", href: { path: { value: path }, pathParams: {}, queryParams: {} } },
  text: words(text),
});
const staff = (request) => request?.headers["x-role"] === "staff";

// `invoke` alone, its contract taking no request: called once, whoever draws it.
export const Notice = {
  async create(resource) {
    return { invoke: async () => ({ entry: link(resource.path, resource.label), assets: [] }) };
  },
};

// `invoke` alone, its contract taking the request: called for each one.
export const Gate = {
  async create(resource) {
    return { invoke: async ({ request }) => (staff(request) ? { entry: link(resource.path, resource.label), assets: [] } : { assets: [] }) };
  },
};

// `prepareEntry` beside `invoke`: prepared once, delivered for each request reading one header.
export const Seasonal = {
  async create(resource) {
    return {
      invoke: async ({ request }) => (staff(request) ? { entry: link(resource.path, resource.label), assets: [] } : { assets: [] }),
      prepareEntry: async () => ({
        text: words(resource.label),
        perRequest: true,
        headerReads: new Set(["x-role"]),
        assets: [],
        deliver: ({ request }) => (staff(request) ? link(resource.path, resource.label) : undefined),
      }),
    };
  },
};
