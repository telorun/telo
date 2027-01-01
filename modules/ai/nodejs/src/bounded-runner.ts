import type { Clock, InvokeContext } from "@telorun/sdk";
import {
  UNCANCELLABLE_CONTEXT,
  createCancellationSource,
  deriveContext,
  isSuspension,
} from "@telorun/sdk";

/**
 * The module's one bounded runner: work items run side by side up to a limit,
 * under one cancellation scope. The agents' tool calls and an operation's
 * content resolutions both run through it, so the two cannot drift on the
 * bound, on what a failure does to the work beside it, or on what cancelling
 * the invocation reaches.
 */

/** Why the runner cancels the work still running. */
export interface BoundedReasons {
  /** An item failed. */
  siblingFailed: string;
  /** The consumer stopped reading before the items finished. */
  abandoned: string;
}

/** What the runner yields: a finished item with its position among the items it
 *  was given, or something a running item reported before it finished. `failed`
 *  tells that an item had failed by then, so this one's outcome is not yielded. */
export type BoundedStep<R, E> = { index: number; outcome: R } | { event: E; failed: boolean };

type Settled<R> = { index: number; outcome: R } | { index: number; error: unknown };

/**
 * Run `items` through `dispatch`, at most `limit` at a time, started in order,
 * yielding each outcome as its item completes. An item may `report` events
 * while it runs; each is yielded ahead of that item's outcome. `report` resolves
 * once the event was taken and the next one asked for, so an item that awaits it
 * goes no faster than the reader and has one event waiting at most.
 *
 * `dispatch` throws only what must end the run. The first such failure cancels
 * the items still running and starts no further one; what they still report is
 * yielded, and once they have settled, it is what this rejects with. A suspension
 * is not a failure: the items beside it finish, no further one starts, and the
 * suspension is raised after them — unless one of them failed, which wins. A
 * cancellation of `ctx` starts no further item and is raised once the running ones
 * have settled. A consumer that stops reading releases every waiting `report`; one
 * that fails on an outcome says so with `throw()`, which ends the run as a failing
 * item does.
 *
 * Items running side by side do so under a cancellation scope of their own,
 * linked to `ctx`, so cancelling the invocation reaches every one. So does an
 * item that `reports`: a consumer may stop reading at its event while it still
 * runs. One item at a time that reports nothing needs no scope and runs on
 * `ctx` itself. The scope runs on `clock`, the operation's `ctx.clock`.
 */
export async function* runBounded<T, R, E = never>(
  items: readonly T[],
  limit: number,
  ctx: InvokeContext | undefined,
  clock: Clock,
  reasons: BoundedReasons,
  dispatch: (
    item: T,
    ctx: InvokeContext | undefined,
    report: (event: E) => Promise<void>,
  ) => Promise<R>,
  reports = false,
): AsyncGenerator<BoundedStep<R, E>> {
  const width = Math.max(1, Math.min(limit, items.length));
  const source = width > 1 || reports ? createCancellationSource(clock) : undefined;
  const scoped = source
    ? deriveContext(ctx ?? UNCANCELLABLE_CONTEXT, { cancellation: source.token })
    : ctx;
  const unlink = source
    ? ctx?.cancellation.onCancelled((reason) => source.cancel(reason))
    : undefined;
  const cancelled = () =>
    source ? source.token.isCancelled : ctx?.cancellation.isCancelled === true;
  const running = new Map<number, Promise<void>>();
  const settled: Settled<R>[] = [];
  const waiting: { event: E; taken: () => void }[] = [];
  let wake: (() => void) | undefined;
  let stopped = false;
  const report = (event: E): Promise<void> =>
    stopped
      ? Promise.resolve()
      : new Promise<void>((taken) => {
          waiting.push({ event, taken });
          wake?.();
        });
  const settle = (item: Settled<R>) => {
    settled.push(item);
    wake?.();
  };
  let next = 0;
  let failure: { error: unknown } | undefined;
  let parked: { error: unknown } | undefined;
  const fail = (error: unknown) => {
    if (failure) return;
    failure = { error };
    source?.cancel(reasons.siblingFailed);
  };
  try {
    for (;;) {
      while (!failure && !parked && !cancelled() && next < items.length && running.size < width) {
        const index = next++;
        running.set(
          index,
          dispatch(items[index]!, scoped, report).then(
            (outcome) => settle({ index, outcome }),
            (error) => settle({ index, error }),
          ),
        );
      }
      // Drained before any outcome is taken, so an item's events precede it.
      for (let item = waiting.shift(); item; item = waiting.shift()) {
        try {
          yield { event: item.event, failed: failure !== undefined };
        } finally {
          item.taken();
        }
      }
      const item = settled.shift();
      if (!item) {
        if (running.size === 0) break;
        // Woken rather than raced: a race would leave a reaction on every running
        // item for each event.
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
        continue;
      }
      running.delete(item.index);
      if ("error" in item) {
        if (isSuspension(item.error)) parked ??= item;
        else fail(item.error);
      } else if (!failure) {
        try {
          yield item;
        } catch (error) {
          fail(error);
        }
      }
    }
    if (failure) throw failure.error;
    if (parked) throw parked.error;
    ctx?.cancellation.throwIfCancelled();
  } finally {
    unlink?.();
    stopped = true;
    // Reached with items in flight only when the consumer stopped reading.
    for (const { taken } of waiting.splice(0)) taken();
    if (running.size > 0) {
      source?.cancel(reasons.abandoned);
      await Promise.all(running.values());
    }
    source?.dispose();
  }
}
