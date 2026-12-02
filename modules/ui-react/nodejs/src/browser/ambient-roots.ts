/** What a browser site reads that no scope holds: the page's clock and the viewer's locale. */

/** How the viewer is shown things: the language the document is drawn in and the zone the server resolved. */
export interface Locale {
  lang: string;
  timeZone: string;
}

const browserZone = (): string => {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

let locale: Locale = { lang: "und", timeZone: browserZone() };
let source: () => number = () => Date.now();

/** The locale of the application document, fixed until the document is revalidated. */
export function setLocale(next: { lang?: string; timeZone?: string }): void {
  const lang = next.lang ?? "und";
  const timeZone = next.timeZone ?? browserZone();
  if (locale.lang !== lang || locale.timeZone !== timeZone) locale = { lang, timeZone };
}

export const currentLocale = (): Locale => locale;

/**
 * The one seam the page's time is read through, in milliseconds since the epoch.
 * It reads the device's clock until the page installs the server-corrected one.
 */
export function setClockSource(read: () => number): void {
  source = read;
}

/** The clock's reading now in milliseconds, whatever the page clock holds. */
export const liveMilliseconds = (): number => source();

/** The clock's reading now in whole seconds, whatever the page clock holds. */
export const liveSeconds = (): number => Math.floor(source() / 1000);

let pinned: number | undefined;

/**
 * Holds the instant every read of `clock` sees until the next tick, so one
 * pass over the page reads one instant; without it, each read is the live one.
 */
export function pinClock(seconds: number | undefined): void {
  pinned = seconds;
}

/** The instant `clock.now` holds: the page clock's tick, else the clock's reading, in whole seconds. */
export const clockSeconds = (): number => pinned ?? liveSeconds();

/** The page's now as a date, in the whole seconds `clock.now` holds: what a relative time or filter value is counted from. */
export const pageNow = (): Date => new Date(clockSeconds() * 1000);

/** The page's now and the delivered zone: what a filter's value relative to now
 *  and a range of days are resolved against, never the device's own. */
export const readMoment = (): { now: string; timeZone: string } => ({ now: pageNow().toISOString(), timeZone: locale.timeZone });
