// A call nothing settles but its cancellation, holding nothing: the process has nothing left to run.
export const wait = {
  async create() {
    return {
      invoke: (inputs, invokeCtx) =>
        new Promise((resolve, reject) =>
          invokeCtx.cancellation.onCancelled(() => {
            try {
              invokeCtx.cancellation.throwIfCancelled();
            } catch (error) {
              reject(error);
            }
          }),
        ),
    };
  },
};

// Returns at once, leaving a detached task waiting an hour on the kernel's clock, as a
// step's retry backoff waits: abandoned when the application stops.
export const abandon = {
  async create(resource, ctx) {
    return {
      async run() {
        ctx.runDetached(() => new Promise((resolve) => ctx.clock.schedule(3_600_000, resolve)));
      },
    };
  },
};

// Holds the application open with nothing else pending, as a server on a socket the kernel
// holds does, and lets go from a timer that keeps no process alive.
export const hold = {
  async create(resource, ctx) {
    return {
      async run() {
        const release = ctx.acquireHold("held open");
        ctx.clock.schedule(200, release, { background: true });
      },
    };
  },
};
