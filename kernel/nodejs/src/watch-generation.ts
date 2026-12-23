import type { Logger } from "@telorun/sdk";

type Listener = (generation: string) => void;
interface Subscription {
  listener: Listener;
  log: () => Logger;
}

/**
 * The watch generation one kernel serves and who listens for it to move.
 * A kernel built outside a watch run holds none and never moves to one.
 */
export class WatchGenerations {
  #current: string | undefined;
  readonly #subscriptions = new Set<Subscription>();

  constructor(initial: string | undefined) {
    this.#current = initial;
  }

  get current(): string | undefined {
    return this.#current;
  }

  /** Returns the unsubscribe function; `log` is the subscriber's, for a throwing listener. */
  subscribe(listener: Listener, log: () => Logger): () => void {
    const subscription: Subscription = { listener, log };
    this.#subscriptions.add(subscription);
    return () => {
      this.#subscriptions.delete(subscription);
    };
  }

  /**
   * Adopts `generation` and tells every listener, in subscription order. Does
   * nothing outside a watch run or when the value is the current one. A listener
   * that throws is logged with its resource and does not stop the others; one
   * unsubscribed while this runs is not called. Answers whether it moved.
   */
  move(generation: string | undefined): boolean {
    if (this.#current === undefined || generation === undefined || generation === this.#current) return false;
    this.#current = generation;
    for (const subscription of [...this.#subscriptions]) {
      if (!this.#subscriptions.has(subscription)) continue;
      try {
        subscription.listener(generation);
      } catch (error) {
        subscription.log().error("A watch generation listener threw", undefined, {
          error,
          eventName: "telo.watch_generation.listener_failed",
        });
      }
    }
    return true;
  }
}
