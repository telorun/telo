// Routers written in code: each answers the `Ui.Router` contract directly.
export const Handwritten = {
  async create(resource) {
    return { invoke: async () => ({ pages: resource.pages, mounts: [], assets: [] }) };
  },
};

// The menu's one entry says how many times a request asked for it.
export const Counted = {
  async create(resource) {
    let calls = 0;
    return {
      invoke: async ({ request } = {}) => {
        const answer = { pages: resource.pages, mounts: [], assets: [] };
        if (request === undefined) return answer;
        calls += 1;
        return {
          ...answer,
          navigation: {
            items: [
              {
                type: "link",
                key: "calls",
                text: { text: `Asked ${calls}`, context: null, lang: "und", computed: false },
                to: { type: "navigate", href: { path: { value: "/counted" }, pathParams: {}, queryParams: {} } },
              },
            ],
          },
        };
      },
    };
  },
};

export const Malformed = {
  async create(resource) {
    return { invoke: async () => ({ pages: resource.pages }) };
  },
};

// Answers its pages with one member the contract refuses, whichever way `fault` says.
export const Faulty = {
  async create(resource) {
    const text = { text: "Oops", context: null, lang: "und", computed: false };
    const faults = {
      "page-with-plain-text": { navigation: { items: [{ type: "page", key: "oops", path: "/", text: "Oops" }] } },
      "menu-without-router": { navigation: { items: [{ type: "menu", key: "oops", text }] } },
      "mount-path-trailing-slash": { mounts: [{ path: "sites/", router: resource.router }] },
    };
    return { invoke: async () => ({ pages: resource.pages, mounts: [], assets: [], ...faults[resource.fault] }) };
  },
};
