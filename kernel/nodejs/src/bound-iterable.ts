import type { InvokeContext } from "@telorun/sdk";
import { runWithAmbientContext } from "./evaluation-context.js";

/** `source` with each pull and its early end run with `context` ambient
 *  (`ctx.bindStream`). It has no `throw`: a consumer ends a stream, never throws into it. */
export function boundIterable<T>(context: InvokeContext, source: AsyncIterable<T>): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const iterator = runWithAmbientContext(context, () => source[Symbol.asyncIterator]());
      return {
        next: () => runWithAmbientContext(context, () => iterator.next()),
        // A source that cannot be ended early is only no longer pulled.
        ...(iterator.return
          ? { return: (value?: unknown) => runWithAmbientContext(context, () => iterator.return!(value)) }
          : {}),
      };
    },
  };
}
