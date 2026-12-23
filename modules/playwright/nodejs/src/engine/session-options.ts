import type { SessionOptions } from "../host-contract.js";

/** `Playwright.SessionOptions` after defaults: what a session is opened, compared and
 *  replayed with. An omitted member stays the browser's own. */
export interface ResolvedSessionOptions {
  viewport?: { width: number; height: number };
  userAgent?: string;
  locale?: string;
  timeZone?: string;
  /** Names in lower case. */
  extraHeaders: Record<string, string>;
  replay: boolean;
}

export function resolveSessionOptions(options: SessionOptions): ResolvedSessionOptions {
  const { viewport, userAgent, locale, timeZone, extraHeaders, replay } = options;
  return {
    ...(viewport == null ? {} : { viewport: { width: Number(viewport.width), height: Number(viewport.height) } }),
    ...(userAgent == null ? {} : { userAgent }),
    ...(locale == null ? {} : { locale }),
    ...(timeZone == null ? {} : { timeZone }),
    extraHeaders: Object.fromEntries(
      Object.entries(extraHeaders ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
    ),
    replay: replay ?? true,
  };
}

export function sameSessionOptions(a: ResolvedSessionOptions, b: ResolvedSessionOptions): boolean {
  return comparable(a) === comparable(b);
}

function comparable({ viewport, userAgent, locale, timeZone, extraHeaders, replay }: ResolvedSessionOptions): string {
  const headers = Object.keys(extraHeaders)
    .sort()
    .map((name) => [name, extraHeaders[name]]);
  return JSON.stringify([viewport?.width, viewport?.height, userAgent, locale, timeZone, headers, replay]);
}
