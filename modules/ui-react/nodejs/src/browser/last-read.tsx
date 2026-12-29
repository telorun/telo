import { currentLocale, readMoment } from "./ambient-roots.js";
import { useClockSite } from "./clock-site.js";
import { dayIn } from "./date-ranges.js";
import { useSay } from "./texts.js";

/** When `at` was, as today reads it: a time of day, with the date where it is not today's in the delivered zone. */
function timeText(at: number): string {
  const { lang, timeZone } = currentLocale();
  const today = dayIn(readMoment().now, timeZone) === dayIn(at, timeZone);
  return new Intl.DateTimeFormat([lang, "en"], { ...(today ? {} : { dateStyle: "medium" }), timeStyle: "short", timeZone }).format(new Date(at));
}

/** Says when what stands above a failed refresh was read. */
export function LastRead({ at }: { at: number }) {
  const say = useSay();
  useClockSite(true, () => timeText(at));
  return (
    <p data-telo-part="query-stale" role="status">
      {say("lastRead", { time: timeText(at) })}
    </p>
  );
}
