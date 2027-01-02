export const Sink = {
  create: async (resource) => {
    const records = [];
    return {
      records,
      sinkId: resource.metadata.name,
      level: 9,
      syncFlushable: true,
      write: (record) => void records.push(record),
      flush: async () => {},
      flushSync: () => {},
      close: async () => {},
    };
  },
};

const isSink = (value) => Array.isArray(value?.records);
const plain = (key, value) => (typeof value === "bigint" ? value.toString() : value);

export const Read = {
  create: async (resource, ctx) => ({
    invoke: async ({ eventName, severity }) => {
      const { records } = ctx.resolveRef(resource.sink, isSink, () => "'sink'", "CapturedLog.Sink");
      return {
        text: JSON.stringify(records, plain),
        records: records
          .filter((record) => (eventName === undefined || record.eventName === eventName) && (severity === undefined || record.severityText === severity))
          .map(({ severityText, message, attributes = {} }) => ({ severity: severityText, message, attributes })),
      };
    },
  }),
};
