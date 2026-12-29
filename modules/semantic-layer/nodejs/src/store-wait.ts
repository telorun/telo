import { ERR_INVOKE_CANCELLED, InvokeError, type CancellationToken, type Clock, type Logger } from "@telorun/sdk";
import type { CacheStore } from "@telorun/cache";

/** The longest anything here waits for a cache store: past it a store is one that does not answer. */
export const STORE_WAIT_MS = 1_000;

/**
 * What `work` answers within `ms`, or nothing where it does not. A caller leaving ends the wait
 * with its cancellation. The work itself cannot be stopped; what it answers later is dropped.
 */
export function answerWithin<T>(
  work: () => Promise<T>,
  ms: number,
  clock: Clock,
  cancellation?: CancellationToken,
): Promise<{ value: T } | undefined> {
  return new Promise((resolve, reject) => {
    let unlink: (() => void) | undefined;
    const end = (settle: () => void) => {
      disarm();
      unlink?.();
      settle();
    };
    const disarm = clock.schedule(ms, () => end(() => resolve(undefined)));
    unlink = cancellation?.onCancelled((reason) => end(() => reject(new InvokeError(ERR_INVOKE_CANCELLED, reason ?? "Invoke cancelled"))));
    (async () => work())().then(
      (value) => end(() => resolve({ value })),
      (error: unknown) => end(() => reject(error)),
    );
  });
}

/**
 * The answers of one dataset on their way into its cache. No question waits for one; the dataset
 * does as it ends, so that none is cut off and none outlives it.
 */
export class AnswerWrites {
  readonly #pending = new Set<Promise<void>>();

  constructor(
    private readonly store: CacheStore,
    private readonly ttlMs: number,
    private readonly clock: Clock,
    private readonly log: Logger,
  ) {}

  keep(key: string, answer: string): void {
    const written = answerWithin(() => this.store.set(key, answer, this.ttlMs, 0), STORE_WAIT_MS, this.clock).then(
      (done) => {
        if (!done) this.log.warn(`The cache store did not take an answer within ${STORE_WAIT_MS / 1000} s; the next question may ask the dataset again`);
      },
      (error: unknown) => this.log.warn("The answer cannot be kept; the next question asks the dataset again", {}, { error }),
    );
    const pending = written.finally(() => this.#pending.delete(pending));
    this.#pending.add(pending);
  }

  /** Ends once every answer is written, or given up on. */
  async settled(): Promise<void> {
    await Promise.all(this.#pending);
  }
}
