import {
  celTimestampFromMillis,
  HOST_CLOCK,
  isCelTimestamp,
  parseTimestamp,
  RuntimeError,
  timestampMillis,
  type CelTimestamp,
  type Clock,
  type ScheduleOptions,
  type VirtualClock,
} from "@telorun/sdk";

/** The host value a host shifts the kernel's clock with: an RFC 3339 instant. */
export const CLOCK_START_HOST_VALUE = "TELO_HOST_CLOCK_START";

/** Calls `fire` every `ms` on `clock` until the returned function disarms it. */
export function scheduleEvery(clock: Clock, ms: number, fire: () => void, options?: ScheduleOptions): () => void {
  let disarm: () => void;
  const arm = () => {
    disarm = clock.schedule(
      ms,
      () => {
        arm();
        fire();
      },
      options,
    );
  };
  arm();
  return () => disarm();
}

interface PendingTimer {
  due: number;
  fire: () => void;
  disarm: () => void;
}

/**
 * One kernel's timers on its source: a pending one is tracked while armed, so the kernel's
 * stop re-arms each it still has as background for its remaining time — work abandoned past
 * `Kernel.Stopped` never keeps the host's run pending. Every timer armed after the stop is
 * background.
 */
export class KernelTimers implements Clock {
  readonly #source: Clock;
  readonly #pending = new Set<PendingTimer>();
  #stopped = false;

  constructor(source: Clock) {
    this.#source = source;
  }

  now(): number {
    return this.#source.now();
  }

  monotonicNow(): number {
    return this.#source.monotonicNow();
  }

  schedule(ms: number, fire: () => void, options?: ScheduleOptions): () => void {
    if (options?.background || this.#stopped) return this.#source.schedule(ms, fire, { background: true });
    const timer: PendingTimer = {
      due: this.#source.monotonicNow() + Math.max(0, ms),
      fire: () => {
        this.#pending.delete(timer);
        fire();
      },
      disarm: () => {},
    };
    timer.disarm = this.#source.schedule(ms, timer.fire);
    this.#pending.add(timer);
    return () => {
      this.#pending.delete(timer);
      timer.disarm();
    };
  }

  /** The kernel stopped: every pending timer it still has is re-armed as background. */
  demote(): void {
    this.#stopped = true;
    for (const timer of [...this.#pending]) {
      timer.disarm();
      timer.disarm = this.#source.schedule(Math.max(0, timer.due - this.#source.monotonicNow()), timer.fire, {
        background: true,
      });
    }
    this.#pending.clear();
  }
}

/**
 * The clock one application tree reads: its source plus a fixed offset in milliseconds,
 * so a shifted clock advances at the source's rate and every timer keeps working. It is what
 * `clock.now`, the deprecated clock functions and `ctx.now()` read, and its source arms every
 * timer the kernel owns and measures every duration; logs and spans keep the host's real
 * time; metric points are stamped on the kernel clock.
 */
export interface KernelClock {
  /** The clock minus its source's time, in milliseconds; fixed for the clock's life. */
  readonly offsetMs: number;
  /** The clock the kernel was given (`KernelOptions.clock`): what arms its timers and
   *  measures its durations. */
  readonly source: Clock;
  /** This clock as a {@link Clock}: the source's readings and timers with the offset added
   *  to its wall reading, so an instant on it is one `ctx.now()` reads. */
  readonly shifted: Clock;
  /** {@link shifted} announcing its moves, when the kernel was given a clock: what a child
   *  process is served. Absent on the host's real time, which a child reads itself. */
  readonly served: VirtualClock | undefined;
  /** The current instant on this clock. */
  now(): CelTimestamp;
}

/** The clock `offsetMs` from `source`, the host's real time without one; its timers armed
 *  through `timers` when given, which must be over the same source. */
export function kernelClock(offsetMs: number, source?: VirtualClock, timers?: KernelTimers): KernelClock {
  const base: Clock = timers ?? source ?? HOST_CLOCK;
  const shifted: Clock = {
    now: () => base.now() + offsetMs,
    monotonicNow: () => base.monotonicNow(),
    schedule: (ms, fire, options) => base.schedule(ms, fire, options),
  };
  const served: VirtualClock | undefined = source && { ...shifted, onMoved: (listener) => source.onMoved(listener) };
  return {
    offsetMs,
    source: base,
    shifted: served ?? shifted,
    served,
    now: () => {
      const instant = celTimestampFromMillis(shifted.now());
      if (!isCelTimestamp(instant)) {
        throw new RuntimeError(
          "ERR_CLOCK_START_INVALID",
          `The kernel's clock, ${offsetMs} ms from the host's, has left the range of a timestamp. ` +
            `Set ${CLOCK_START_HOST_VALUE} to an instant nearer the present.`,
        );
      }
      return instant;
    },
  };
}

/** The host's own clock, for a context no kernel clock reaches. */
export const SYSTEM_CLOCK: KernelClock = kernelClock(0);

/** How much of a refused value a refusal quotes. */
const QUOTED_LENGTH = 64;

/**
 * The clock a kernel reads over `source`: `TELO_HOST_CLOCK_START` in the environment it was
 * handed, else the offset its starter gave it, else the source's own. The start is read once,
 * so the offset is the start minus the source's time now, truncated to whole milliseconds; a
 * value that is no RFC 3339 instant is `ERR_CLOCK_START_INVALID`, naming the variable.
 */
export function clockOf(
  env: Record<string, string | undefined>,
  inheritedOffsetMs: number | undefined,
  source?: VirtualClock,
  timers?: KernelTimers,
): KernelClock {
  const start = env[CLOCK_START_HOST_VALUE];
  if (start === undefined) return kernelClock(inheritedOffsetMs ?? 0, source, timers);
  const instant = parseTimestamp(start);
  if (!isCelTimestamp(instant)) {
    const quoted = start.length > QUOTED_LENGTH ? `${start.slice(0, QUOTED_LENGTH)}…` : start;
    throw new RuntimeError(
      "ERR_CLOCK_START_INVALID",
      `Host value ${CLOCK_START_HOST_VALUE} is ${JSON.stringify(quoted)}, which is not an RFC 3339 instant ` +
        `between 0001-01-01T00:00:00Z and 9999-12-31T23:59:59Z. Write the instant the clock starts at, ` +
        `such as 2026-03-01T09:00:00Z, or unset it to read the host's clock.`,
    );
  }
  return kernelClock(Math.trunc(timestampMillis(instant) - (source ?? HOST_CLOCK).now()), source, timers);
}
