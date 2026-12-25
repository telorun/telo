/**
 * What a CARVED place holds in a region: a place another site or instance
 * judges, beneath a region a key reads. It carries no content and no presence
 * — it stands at the place's union position whatever the witness takes there —
 * so what the key needs of the place enters only as a declared read.
 *
 * Browser-safe.
 */
export const CARVED_PLACE = "$site";

/** A carved place's stand-in where a union above it is decided in parts: the
 *  carve it is, by its union path — a value no author writes. */
const CARVE_STAND_IN = "\u0000carved-site:";

export function carveStandIn(unionKeys: readonly (string | number)[]): string {
  return `${CARVE_STAND_IN}${JSON.stringify(unionKeys)}`;
}

/** The union path text of the carve `value` stands in for, or `undefined`. */
export function carveOfStandIn(value: unknown): string | undefined {
  return typeof value === "string" && value.startsWith(CARVE_STAND_IN) ? value.slice(CARVE_STAND_IN.length) : undefined;
}

/** Whether `value` stands in for a carved place, in either spelling. */
export function isCarvedPlace(value: unknown): boolean {
  return value === CARVED_PLACE || carveOfStandIn(value) !== undefined;
}
