export interface RestartDelays {
  readonly initialMs: number;
  readonly maxMs: number;
}

/** The delay before the restart following `failures` exits in a row: the initial one, doubled
 *  for each of them, up to the longest. */
export function restartDelay(delays: RestartDelays, failures: number): number {
  return Math.min(delays.initialMs * 2 ** failures, delays.maxMs);
}

/** How many exits in a row the next delay counts: none once the program stayed ready for the
 *  longest delay. */
export function exitsInARow(delays: RestartDelays, failures: number, readyForMs: number): number {
  return readyForMs >= delays.maxMs ? 0 : failures;
}
