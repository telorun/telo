import type { AroundDownload } from "@telorun/kernel";

import { reportPhase } from "./phase-progress.js";

/** A source address as printed: userinfo, query and fragment can hold credentials and are dropped. */
export function printableSourceUrl(url: string): string {
  const withoutTail = url.replace(/[?#].*$/s, "");
  return withoutTail.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, "$1");
}

/**
 * Reports one manifest download. The transports' sources run it around the
 * download itself, so a read the manifest cache, a download under way or a kept
 * one answers prints nothing.
 */
export const reportFetch: AroundDownload = (url, download) =>
  reportPhase(printableSourceUrl(url), { doing: "fetching", done: "fetched" }, download);
