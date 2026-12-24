export const Sink = {
  create: async (resource) => {
    const records = [];
    return {
      records,
      sinkId: resource.metadata.name,
      level: 13,
      syncFlushable: true,
      write: (record) => void records.push(record),
      flush: async () => {},
      flushSync: () => {},
      close: async () => {},
    };
  },
};

const isSink = (value) => Array.isArray(value?.records);

export const Read = {
  create: async (resource, ctx) => ({
    invoke: async () => ({
      warnings: ctx
        .resolveRef(resource.sink, isSink, () => "'sink'", "CapturedLog.Sink")
        .records.map(({ eventName = null, message, attributes = {}, error }) => ({
          eventName,
          message,
          attributes,
          error: error?.type ?? null,
        })),
    }),
  }),
};
