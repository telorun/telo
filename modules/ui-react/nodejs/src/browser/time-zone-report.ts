/** The cookie the browser reports its detected zone through, read by the server's request negotiation. */
export const TIME_ZONE_COOKIE = "telo-time-zone";

/** Four hundred days, the longest a browser keeps a cookie. */
const MAX_AGE_SECONDS = 34_560_000;

/** What the browser reported at boot: the zone it detected, and whether the cookie had to change to say so. */
export interface TimeZoneReport {
  detected: string;
  changed: boolean;
}

/** The zone the browser detects for itself; nothing when it cannot say. */
function detectedZone(): string | undefined {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return typeof zone === "string" && zone !== "" ? zone : undefined;
}

/** The report the cookie holds now; nothing when it holds none. */
export function readTimeZoneCookie(): string | undefined {
  return cookieValue(TIME_ZONE_COOKIE);
}

function cookieValue(name: string): string | undefined {
  for (const part of document.cookie.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

/**
 * Writes the detected zone to the `telo-time-zone` cookie when it differs, so
 * every request after it, a navigation and a form post included, carries it.
 * Nothing when the browser detects none.
 */
export function reportTimeZone(): TimeZoneReport | undefined {
  const detected = detectedZone();
  if (detected === undefined) return undefined;
  if (cookieValue(TIME_ZONE_COOKIE) === detected) return { detected, changed: false };
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${TIME_ZONE_COOKIE}=${detected}; Path=/; SameSite=Lax; Max-Age=${MAX_AGE_SECONDS}${secure}`;
  return { detected, changed: true };
}
