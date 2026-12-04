// What the store held when it closed, and every write it refused once closed.
export const record = { points: 0, refused: 0 };

export const store = {
  async create(resource, ctx) {
    let closed = false;
    return {
      ingest(points) {
        if (closed) record.refused += points;
        else record.points += points;
      },
      init: () =>
        ctx.effect("open", () => ({
          inverse: () => {
            closed = true;
          },
        })),
    };
  },
};

export const sink = {
  async create(resource, ctx) {
    let draining = Promise.resolve();
    return {
      sinkId: "storing",
      teardownPriority: 1000,
      write(batch) {
        const points = batch.scopes.flatMap((s) => s.metrics).flatMap((m) => m.points).length;
        // Delivered asynchronously, as a store over a driver delivers.
        draining = draining.then(() => new Promise((resolve) => setTimeout(resolve, 20))).then(() => {
          ctx.resolveRef(resource.store, (v) => typeof v?.ingest === "function", () => "store", "Self.Store").ingest(points);
        });
      },
      flush: () => draining,
      flushSync() {},
      close: () => draining,
    };
  },
};
