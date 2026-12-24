// A cancellation source and a step context each need a clock; nothing falls back to one.
import { createCancellationSource, HOST_CLOCK, type InvokeStepContext, type Logger } from "../../../src/index.js";

createCancellationSource(HOST_CLOCK);
// @ts-expect-error a source runs on the clock it is handed
createCancellationSource();

declare const log: Logger;

const clocked: InvokeStepContext = {
  expandValue: (value) => value,
  invoke: async () => null,
  invokeResolved: async () => null,
  clock: HOST_CLOCK,
  log,
};
// @ts-expect-error a step's timeout and retry backoff run on the context's clock
const unclocked: InvokeStepContext = {
  expandValue: (value) => value,
  invoke: async () => null,
  invokeResolved: async () => null,
  log,
};

export { clocked, unclocked };
