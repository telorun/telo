/** PromQL durations, held as integer milliseconds. */

const UNIT_MS: Readonly<Record<string, number>> = {
  y: 365 * 24 * 3600_000,
  w: 7 * 24 * 3600_000,
  d: 24 * 3600_000,
  h: 3600_000,
  m: 60_000,
  s: 1000,
  ms: 1,
};

const DURATION_PATTERN = /^(?:(\d+)y)?(?:(\d+)w)?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?(?:(\d+)ms)?$/;
const ORDER = ["y", "w", "d", "h", "m", "s", "ms"] as const;

/** Prometheus' duration grammar (`1h30m`, `5m`, `250ms`, `1y`); `undefined` for anything else. */
export function parsePromDuration(text: string): number | undefined {
  if (text === "" || text === "0") return text === "0" ? 0 : undefined;
  const match = DURATION_PATTERN.exec(text);
  if (!match) return undefined;
  let total = 0;
  let any = false;
  ORDER.forEach((unit, index) => {
    const digits = match[index + 1];
    if (digits === undefined) return;
    any = true;
    total += Number(digits) * UNIT_MS[unit]!;
  });
  return any && Number.isSafeInteger(total) ? total : undefined;
}

/** A duration as Prometheus writes it: years and weeks only when exact, `0s` for zero. */
export function formatPromDuration(ms: number): string {
  if (ms < 0) return `-${formatPromDuration(-ms)}`;
  if (ms === 0) return "0s";
  let rest = ms;
  let out = "";
  const take = (unit: string, exact: boolean) => {
    const mult = UNIT_MS[unit]!;
    if (exact && rest % mult !== 0) return;
    const count = Math.floor(rest / mult);
    if (count > 0) {
      out += `${count}${unit}`;
      rest -= count * mult;
    }
  };
  take("y", true);
  take("w", true);
  take("d", false);
  take("h", false);
  take("m", false);
  take("s", false);
  take("ms", false);
  return out;
}
