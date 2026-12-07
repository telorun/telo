import { celTimestampFromMillis, isCelTimestamp, parseTimestamp, RuntimeError, timestampMillis, type CelTimestamp } from "@telorun/sdk";

/** The host value a host shifts the kernel's clock with: an RFC 3339 instant. */
export const CLOCK_START_HOST_VALUE = "TELO_HOST_CLOCK_START";

/**
 * The clock one application tree reads: the host's real time plus a fixed offset in
 * milliseconds, so a shifted clock advances at the real rate and every timer keeps working.
 * It is what `clock.now`, the deprecated clock functions and `ctx.now()` read; logs and spans
 * keep the host's real time; metric points are stamped on the kernel clock.
 */
export interface KernelClock {
  /** The clock minus the host's real time, in milliseconds; fixed for the clock's life. */
  readonly offsetMs: number;
  /** The current instant on this clock. */
  now(): CelTimestamp;
}

export function kernelClock(offsetMs: number): KernelClock {
  return {
    offsetMs,
    now: () => {
      const instant = celTimestampFromMillis(Date.now() + offsetMs);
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
 * The clock a kernel reads: `TELO_HOST_CLOCK_START` in the environment it was handed, else
 * the offset its starter gave it, else the host's own. The start is read once, so the offset
 * is the start minus the host's real time now, truncated to whole milliseconds; a value that
 * is no RFC 3339 instant is `ERR_CLOCK_START_INVALID`, naming the variable.
 */
export function clockOf(env: Record<string, string | undefined>, inheritedOffsetMs: number | undefined): KernelClock {
  const start = env[CLOCK_START_HOST_VALUE];
  if (start === undefined) return kernelClock(inheritedOffsetMs ?? 0);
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
  return kernelClock(Math.trunc(timestampMillis(instant) - Date.now()));
}
