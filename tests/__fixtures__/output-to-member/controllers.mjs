export const Feed = {
  async create() {
    return {
      async invoke() {
        return (async function* () {
          yield { token: "a" };
          yield { token: "b" };
        })();
      },
    };
  },
};

export const Sink = {
  async create() {
    return {
      async invoke(inputs) {
        const tokens = [];
        for await (const sample of inputs.samples) tokens.push(sample.token);
        return tokens;
      },
    };
  },
};

export const Recorder = {
  async create(resource, ctx) {
    const source = ctx.ensureKindRef(resource.source);
    const record = ctx.ensureKindRef(resource.record);
    return {
      async invoke(inputs, invokeCtx) {
        const time = "2026-12-02T00:00:00Z";
        const samples = await ctx.invoke(source.kind, source.name, {}, { holderInputs: { time }, ctx: invokeCtx });
        return ctx.invoke(record.kind, record.name, resource.inputs ?? {}, { holderInputs: { time, samples }, ctx: invokeCtx });
      },
    };
  },
};

export const Envelope = {
  async create() {
    return {
      async invoke() {
        return { items: [{ token: "a" }, { token: "b" }], total: 2 };
      },
    };
  },
};

// Hands `record` the value at the `from` pointer its kind declares, `/items`.
export const EnvelopeRecorder = {
  async create(resource, ctx) {
    const source = ctx.ensureKindRef(resource.source);
    const record = ctx.ensureKindRef(resource.record);
    return {
      async invoke(inputs, invokeCtx) {
        const time = "2026-12-02T00:00:00Z";
        const { items } = await ctx.invoke(source.kind, source.name, {}, { holderInputs: { time }, ctx: invokeCtx });
        return ctx.invoke(record.kind, record.name, {}, { holderInputs: { time, samples: items }, ctx: invokeCtx });
      },
    };
  },
};
