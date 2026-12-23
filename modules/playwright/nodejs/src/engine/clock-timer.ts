import type { Clock } from "@telorun/sdk";

/** The longest delay a host timer honours; a longer one would fire at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Arm housekeeping `ms` from now, however long that is; returns the disarm. */
export function armBackground(clock: Clock, ms: number, fire: () => void): () => void {
  const due = clock.monotonicNow() + ms;
  let disarm = (): void => {};
  const arm = (): void => {
    const left = Math.max(0, due - clock.monotonicNow());
    disarm = clock.schedule(Math.min(left, MAX_TIMER_MS), () => (left > MAX_TIMER_MS ? arm() : fire()), {
      background: true,
    });
  };
  arm();
  return () => disarm();
}
