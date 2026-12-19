/** A mount whose controller exposes no register(). */
export const plate = {
  async create() {
    return {};
  },
};

/** Registers the mount its slot holds when invoked, as a server does. */
export const holder = {
  async create(resource) {
    return {
      async invoke() {
        resource.mount.register("/");
        return {};
      },
    };
  },
};
