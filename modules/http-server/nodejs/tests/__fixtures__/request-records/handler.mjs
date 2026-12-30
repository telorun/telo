import { ERR_INVOKE_CANCELLED, InvokeError, Stream } from "@telorun/sdk";

const cancelled = (context) =>
  new Promise((_resolve, reject) => {
    context.cancellation.onCancelled(() => reject(new InvokeError(ERR_INVOKE_CANCELLED, "client went away")));
  });

const left = (context) => new Promise((resolve) => context.cancellation.onCancelled(resolve));

const dropped = () =>
  Object.assign(new Error("The socket connection was closed unexpectedly."), { code: "ECONNRESET" });

const streamed = (generator) => ({ output: new Stream(generator) });

const item = ({ items }, text) =>
  items === "bytes" ? Buffer.from(text) : items === "frames" ? { data: text } : text;

const answers = {
  answer: () => ({ ok: true }),
  answerStatus500: () => ({ ok: false }),
  // More than a connection buffers, answered in one piece.
  large: () => "x".repeat(32 * 1024 * 1024),
  crash: () => {
    throw new TypeError("Cannot read properties of undefined (reading 'amount')");
  },
  codedFailure: () => {
    throw new InvokeError("ERR_SUPPLIER_DOWN", "the supplier is down");
  },
  refusal: () => {
    throw new InvokeError("ERR_ORDER_REFUSED", "the order is refused");
  },
  dropStream: (ctx, _context, resource) =>
    streamed(
      (async function* () {
        ctx.log.info("streaming");
        yield item(resource, "first");
        throw dropped();
      })(),
    ),
  unwritableItem: () =>
    streamed(
      (async function* () {
        yield "first";
        yield { not: "text" };
      })(),
    ),
  // Open before anything reads it, and closed only by being told to.
  openSource: (ctx) => ({
    output: new Stream(
      new ReadableStream({
        pull: (controller) => controller.enqueue("chunk"),
        cancel: () => ctx.log.info("source closed"),
      }),
    ),
  }),
  // Its first pull ends only with the request's cancellation.
  pendingSource: (ctx, context) =>
    streamed(
      (async function* () {
        try {
          await cancelled(context);
        } finally {
          ctx.log.info("source closed");
        }
      })(),
    ),
  cancelledCall: () => {
    throw new InvokeError(ERR_INVOKE_CANCELLED, "the call was cancelled");
  },
  errorPart: () =>
    streamed(
      (async function* () {
        yield { type: "error", error: { message: "the model refused" } };
      })(),
    ),
  cancelledProducer: (_ctx, _context, resource) =>
    streamed(
      (async function* () {
        yield item(resource, "first");
        throw new InvokeError(ERR_INVOKE_CANCELLED, "the producer was cancelled");
      })(),
    ),
  // One chunk, then a pull pending until the request is cancelled, as a fetch's body is.
  silentStream: (ctx, context, resource) =>
    streamed(
      (async function* () {
        yield item(resource, "first");
        ctx.log.info("pending");
        await cancelled(context);
      })(),
    ),
  // More than a reader that has stopped reading takes, so the encoder sits idle.
  floodStream: (ctx, context, resource) =>
    streamed(
      (async function* () {
        ctx.log.info("pending");
        const chunk = item(resource, "x".repeat(64 * 1024));
        while (!context.cancellation.isCancelled) yield chunk;
      })(),
    ),
  waitThenCrash: async (ctx, context) => {
    ctx.setUnitAttributes(context, { "order.id": "ord_881" });
    ctx.log.info("pending");
    await left(context);
    return answers.crash();
  },
  waitThenRefuse: async (ctx, context) => {
    ctx.log.info("pending");
    await left(context);
    return answers.refusal();
  },
  collect: async (ctx, context) => {
    ctx.log.info("pending");
    await cancelled(context);
  },
};

export const handler = {
  schema: { type: "object", additionalProperties: true },
  async create(resource, ctx) {
    return { invoke: async (_inputs, context) => answers[resource.does](ctx, context, resource) };
  },
};
