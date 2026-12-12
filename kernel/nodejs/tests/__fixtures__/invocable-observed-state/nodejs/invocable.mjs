// An invocable that learns something from each call and reports it.
export const tally = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    let runs = 0;
    return {
      async invoke() {
        runs += 1;
        await ctx.setStatus({ runs });
        return { runs };
      },
    };
  },
};

// An invocable that declares `status:` and never reports it; each call waits
// until a second is in flight, and every publication counts its snapshot.
export const silent = {
  schema: { type: "object", additionalProperties: true },
  async create() {
    let snapshots = 0;
    let waiting = [];
    return {
      async invoke() {
        await new Promise((resolve) => {
          waiting.push(resolve);
          if (waiting.length === 2) {
            for (const release of waiting) release();
            waiting = [];
          }
        });
        return {};
      },
      snapshot() {
        snapshots += 1;
        return { snapshots };
      },
    };
  },
};

// A mount reporting observed state while it initializes.
export const plate = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return {
      async init() {
        await ctx.setStatus({ seen: 1 });
      },
    };
  },
};

// An invocable holding call edges it never makes.
export const caller = {
  schema: { type: "object", additionalProperties: true },
  async create() {
    return { async invoke() { return {}; } };
  },
};
