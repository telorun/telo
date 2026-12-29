import { useEffect, useRef } from "react";

/**
 * `reloadEvery` outside a component: `reload` every `interval` milliseconds
 * between `start` and `stop`. A tick is skipped while `inFlight` says a read is
 * under way, and is not run while the document is hidden; the document visible
 * again, it runs one read if an interval has passed since the last tick or
 * `start`, and the interval starts again from it. Starting reads nothing: who
 * starts it says whether a read is due.
 */
export class ReloadTimer {
  private stopping?: () => void;
  /** When the timer last read, or was started. */
  private last = 0;

  constructor(
    private readonly interval: number,
    private readonly inFlight: () => boolean,
    private readonly reload: () => void,
  ) {}

  get running(): boolean {
    return this.stopping !== undefined;
  }

  start(): void {
    if (this.stopping) return;
    const interval = this.interval;
    this.last = Date.now();
    const tick = () => {
      if (document.visibilityState === "hidden" || this.inFlight()) return;
      this.last = Date.now();
      this.reload();
    };
    let timer = setInterval(tick, interval);
    const catchUp = () => {
      if (document.visibilityState === "hidden" || Date.now() - this.last < interval) return;
      clearInterval(timer);
      tick();
      timer = setInterval(tick, interval);
    };
    document.addEventListener("visibilitychange", catchUp);
    this.stopping = () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", catchUp);
    };
  }

  stop(): void {
    this.stopping?.();
    this.stopping = undefined;
  }
}

/**
 * `reloadEvery` in a component: a {@link ReloadTimer} running while `active` —
 * the node is shown. Nothing runs when `interval` is unset.
 */
export function useReloadEvery(interval: number | undefined, active: boolean, inFlight: () => boolean, reload: () => void): void {
  const latest = useRef({ inFlight, reload });
  latest.current = { inFlight, reload };
  useEffect(() => {
    if (interval === undefined || !active) return;
    const timer = new ReloadTimer(
      interval,
      () => latest.current.inFlight(),
      () => latest.current.reload(),
    );
    timer.start();
    return () => timer.stop();
  }, [interval, active]);
}
