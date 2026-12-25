const record = (entry) => globalThis.__acme.log.push(entry);

export const Page = {
  create: (resource, ctx) => ({
    init: () => ctx.effect("open", async () => ({ result: record(`+${resource.metadata.name}`), inverse: () => record(`-${resource.metadata.name}`) })),
    invoke: async () => ({}),
  }),
};

export const Reader = {
  create: (resource, ctx) => {
    const declared = () => ctx.declarationHandle(ctx.resolveDeclaredManifest(resource.link.name, resource.link.alias));
    let early = "";
    return {
      init() {
        // Before the page the link names is created, when the loop reaches this first.
        if (resource.link && !globalThis.__acme.log.includes(`+${resource.link.name}`)) early = declared();
      },
      async invoke() {
        let refused = "";
        try {
          ctx.declarationHandle({});
        } catch (error) {
          refused = error.code;
        }
        return {
          early,
          declared: resource.link ? declared() : "",
          live: resource.peer ? ctx.declarationHandle(resource.peer) : "",
          refused,
        };
      },
    };
  },
};
