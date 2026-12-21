// The greeting arrives compiled; each controller evaluates it on its own occasion.
const greet = (resource, ctx) => ctx.expandValue(resource.greeting, { name: "Ada" });

export const Greeter = {
  async create(resource, ctx) {
    return {
      async init() {
        await ctx.setStatus({ greeting: greet(resource, ctx) });
      },
    };
  },
};

export const Announcer = {
  async create(resource, ctx) {
    return {
      async run() {
        await ctx.setStatus({ greeting: greet(resource, ctx) });
      },
    };
  },
};
