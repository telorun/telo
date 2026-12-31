/** The time a registration runs on: the clock, its waits and the jitter. */
import { setTimeout as delay } from "node:timers/promises";

export interface RegistrationTiming {
  /** Milliseconds, from any fixed origin. */
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** In `[0, 1)`. */
  random(): number;
  /** A signal that aborts after `ms`: one request's deadline. */
  deadline(ms: number): AbortSignal;
}

export const processTiming: RegistrationTiming = {
  now: () => performance.now(),
  sleep: async (ms, signal) => {
    await delay(ms, undefined, { signal });
  },
  random: () => Math.random(),
  deadline: (ms) => AbortSignal.timeout(ms),
};
