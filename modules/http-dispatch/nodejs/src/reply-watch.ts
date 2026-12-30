import type { RequestTrace } from "./request-scope.js";

/**
 * The watch on a streamed reply: its first failure is reported to the request, once, as
 * unclaimed, where it is thrown — before the response is torn down, and before an encoder
 * turns it into a frame of its own. Nothing is reported once the request is cancelled,
 * since a throw is then part of the teardown.
 */
export function watchedReply(
  request: Pick<RequestTrace, "context" | "reject">,
  onFailure: ((error: unknown) => Promise<void> | void) | undefined,
) {
  let reported = false;
  const report = async (error: unknown): Promise<void> => {
    if (reported || request.context.cancellation.isCancelled) return;
    reported = true;
    request.reject(error, { unclaimed: true });
    try {
      await onFailure?.(error);
    } catch {
      /* operator hook should never fail the response — swallow */
    }
  };
  /** `source`, each failing pull reported. It has no `throw`: a reply is ended, never thrown into. */
  const watch = <T>(source: AsyncIterable<T>, check?: (chunk: T) => void): AsyncIterable<T> => ({
    [Symbol.asyncIterator]() {
      // Opened at the first use: a source that throws when opened (a locked stream) is
      // a failure of the reply like any other.
      let iterator: AsyncIterator<T> | undefined;
      const open = () => (iterator ??= source[Symbol.asyncIterator]());
      const reporting = async <R>(step: () => R | Promise<R>): Promise<R> => {
        try {
          return await step();
        } catch (error) {
          await report(error);
          throw error;
        }
      };
      return {
        next: () =>
          reporting(async () => {
            const pulled = await open().next();
            if (!pulled.done) check?.(pulled.value);
            return pulled;
          }),
        return: async (value?: unknown): Promise<IteratorResult<T>> => {
          const opened = await reporting(open);
          return opened.return ? opened.return(value) : { done: true, value };
        },
      };
    },
  });
  return { watch, report };
}
