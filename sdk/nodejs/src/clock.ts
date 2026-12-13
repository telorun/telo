/**
 * Where a runtime reads the time and arms the timers it owns. A kernel reads its
 * host's real time unless the host embedding it passes one of its own
 * (`KernelOptions.clock`), such as a {@link ManualClock}.
 */
export interface Clock {
  /** The current instant, in epoch milliseconds. It may step when the host's wall clock does. */
  now(): number;
  /** Milliseconds on a timeline that never steps backward and has no fixed origin: what
   *  a duration is measured on. */
  monotonicNow(): number;
  /** Calls `fire` once, `ms` milliseconds from now on the monotonic timeline; the returned
   *  function disarms it. An armed timer keeps the host's run pending until it fires or is
   *  disarmed; a {@link ScheduleOptions.background} one never does. */
  schedule(ms: number, fire: () => void, options?: ScheduleOptions): () => void;
}

/** How {@link Clock.schedule} arms a timer. */
export interface ScheduleOptions {
  /** Nothing awaits the timer (a renewal, a sweep, an export interval), so it never keeps
   *  the host's run pending. Default `false`. */
  background?: boolean;
}

/**
 * A clock that stands still between the moves it announces: its readings change only
 * when it calls its {@link onMoved} listeners. Every other clock than the host's real
 * time is one, because a kernel hands its readings to a child process as a mirror, and
 * a mirror is exact only for a clock that says when it moves.
 */
export interface VirtualClock extends Clock {
  /** Calls `listener` synchronously each time the readings change: after `now()` and
   *  `monotonicNow()` return the new values and before any timer due at the new instant
   *  fires, once per distinct instant, listeners in the order they were added. A
   *  listener's throw leaves the move as a timer's would. The returned function removes
   *  the listener; calling it again does nothing. */
  onMoved(listener: () => void): () => void;
}

interface ArmedTimer {
  due: number;
  sequence: number;
  background: boolean;
  fire(): void;
}

/**
 * A clock that moves only when told to: {@link advance} moves both readings forward
 * together and fires, in due order, every timer falling due on the way. For a host
 * that replays or steps an application's time, a test among them.
 */
export class ManualClock implements VirtualClock {
  readonly #startMs: number;
  #elapsed = 0;
  #sequence = 0;
  readonly #timers: ArmedTimer[] = [];
  readonly #listeners = new Set<{ listener: () => void }>();

  constructor(startMs: number) {
    this.#startMs = startMs;
  }

  onMoved(listener: () => void): () => void {
    const entry = { listener };
    this.#listeners.add(entry);
    return () => void this.#listeners.delete(entry);
  }

  #moveTo(elapsed: number): void {
    if (elapsed <= this.#elapsed) return;
    this.#elapsed = elapsed;
    for (const entry of [...this.#listeners]) if (this.#listeners.has(entry)) entry.listener();
  }

  now(): number {
    return this.#startMs + this.#elapsed;
  }

  monotonicNow(): number {
    return this.#elapsed;
  }

  schedule(ms: number, fire: () => void, options?: ScheduleOptions): () => void {
    const timer = {
      due: this.#elapsed + Math.max(0, ms),
      sequence: this.#sequence++,
      background: options?.background === true,
      fire,
    };
    this.#timers.push(timer);
    return () => {
      const at = this.#timers.indexOf(timer);
      if (at !== -1) this.#timers.splice(at, 1);
    };
  }

  /** How many pending timers are armed and have neither fired nor been disarmed — what a
   *  host stepping this clock reads to see that nothing is left pending. A background timer
   *  is never counted, and a timer already counts as removed while its `fire` runs. Never
   *  moves the clock. */
  timerCount(): number {
    let pending = 0;
    for (const timer of this.#timers) if (!timer.background) pending++;
    return pending;
  }

  /** Moves the time `ms` forward, firing each timer as the time reaches it; ties fire in
   *  the order they were armed, and a timer armed by one firing fires in the same advance
   *  when it falls due inside it. The listeners hear of each instant the time stops at:
   *  every one a timer falls due at, then the end when no timer is due there. */
  advance(ms: number): void {
    const until = this.#elapsed + Math.max(0, ms);
    for (;;) {
      let next: ArmedTimer | undefined;
      for (const timer of this.#timers) {
        if (timer.due > until) continue;
        if (!next || timer.due < next.due || (timer.due === next.due && timer.sequence < next.sequence)) next = timer;
      }
      if (!next) break;
      this.#timers.splice(this.#timers.indexOf(next), 1);
      this.#moveTo(next.due);
      next.fire();
    }
    this.#moveTo(until);
  }
}

/** The host's real time and timers: a kernel's clock unless its host passes one
 *  (`KernelOptions.clock`). A pending timer holds the event loop open; a background one is
 *  unref'd where the platform allows. */
export const HOST_CLOCK: Clock = {
  now: () => Date.now(),
  monotonicNow: () => performance.now(),
  schedule: (ms, fire, options) => {
    const timer = setTimeout(fire, ms);
    if (options?.background) (timer as { unref?: () => void }).unref?.();
    return () => clearTimeout(timer);
  },
};
