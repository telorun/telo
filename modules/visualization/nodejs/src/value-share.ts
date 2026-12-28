/** How far a value is on the way from one end of a stretch to the other: 0 at the first, 1 at the last. */
export function shareOf(value: number, low: number, high: number): number {
  const whole = high - low;
  // Two ends can be further apart than the largest number there is; their halves are not.
  return Number.isFinite(whole) ? (value - low) / whole : (value / 2 - low / 2) / (high / 2 - low / 2);
}

/** The value so far on the way. */
export const valueAt = (share: number, low: number, high: number): number => low * (1 - share) + high * share;
