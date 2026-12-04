// The JavaScript twin of the `napi-controller-meter` fixture crate: the same
// instruments, recorded through `ctx.meter` and `ctx.controllerMeter` in the
// kernel's own process.
export const probe = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    const { prefix } = resource;
    const calls = ctx.meter.createCounter(`${prefix}.calls`, { unit: "{call}" });
    const size = ctx.meter.createHistogram(`${prefix}.size`, {
      unit: "By",
      description: "Payload size.",
      advice: { explicitBucketBoundaries: [10, 100] },
    });
    ctx.meter.createObservableGauge(`${prefix}.depth`, (result) => result.observe(7, { queue: "orders" }));
    const own = ctx.controllerMeter.createCounter(`${prefix}.own`);
    return {
      invoke(inputs) {
        if (inputs.conflict) {
          try {
            ctx.meter.createHistogram(`${prefix}.calls`);
          } catch (refusal) {
            return { conflict: refusal.code };
          }
          throw new Error("a histogram under the counter's name was not refused");
        }
        calls.add(1, { channel: "web" });
        size.record(42);
        own.add(1);
        return { recorded: true };
      },
    };
  },
};
