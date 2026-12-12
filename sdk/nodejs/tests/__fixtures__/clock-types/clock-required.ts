// A cancellation source and a step context each need a clock; nothing falls back to one.
import { createCancellationSource, HOST_CLOCK, type InvokeStepContext } from "../../../src/index.js";

createCancellationSource(HOST_CLOCK);
// @ts-expect-error a source runs on the clock it is handed
createCancellationSource();

const clocked: InvokeStepContext = {
  expandValue: (value) => value,
  invoke: async () => null,
  invokeResolved: async () => null,
  clock: HOST_CLOCK,
};
// @ts-expect-error a step's timeout and retry backoff run on the context's clock
const unclocked: InvokeStepContext = {
  expandValue: (value) => value,
  invoke: async () => null,
  invokeResolved: async () => null,
};

export { clocked, unclocked };
