import { celTimestampFromMillis, createCancellationSource, timestampMillis } from "@telorun/sdk";

const reading = (ctx) => ({
  nowMillis: timestampMillis(ctx.now()),
  startSeen: ctx.env.TELO_HOST_CLOCK_START ?? null,
});

export const probe = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return {
      provide() {
        return reading(ctx);
      },
      /** What `ctx.clock` and `ctx.now()` read, side by side. */
      clockReading() {
        return { clockMillis: ctx.clock.now(), nowMillis: timestampMillis(ctx.now()) };
      },
      /** Arms a timer `ms` ahead on `ctx.clock` and answers whether it has fired. */
      timer(ms) {
        let fired = false;
        ctx.clock.schedule(ms, () => (fired = true));
        return () => fired;
      },
      /** Arms a deadline `ms` ahead — `at` an instant, else a duration — on a source the
       *  context minted, or a free one handed `ctx.clock`, and answers whether it has tripped. */
      deadline(how, ms, minted) {
        const source = minted ? ctx.createCancellationSource() : createCancellationSource(ctx.clock);
        if (how === "at") source.cancelAt(celTimestampFromMillis(timestampMillis(ctx.now()) + ms));
        else source.cancelAfter(ms);
        return () => source.token.isCancelled;
      },
    };
  },
};

export const report = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return {
      run() {
        ctx.stdout.write(`${JSON.stringify(reading(ctx))}\n`);
      },
    };
  },
};
