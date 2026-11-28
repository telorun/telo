import { celTimestampFromMillis, timestampMillis } from "@telorun/sdk";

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
      /** Arms a deadline `ms` ahead on the context's clock and answers the real time it took to trip. */
      deadline(ms) {
        const source = ctx.createCancellationSource();
        const armed = Date.now();
        return new Promise((resolve) => {
          source.token.onCancelled(() => {
            source.dispose();
            resolve(Date.now() - armed);
          });
          source.cancelAt(celTimestampFromMillis(timestampMillis(ctx.now()) + ms));
        });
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
