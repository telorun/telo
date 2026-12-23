import { BrowserFailure } from "@telorun/playwright";
import type { Tab } from "./tab.js";

/** Where a page operation was when it failed. */
export type FailurePhase = "locating" | "navigating" | "scripting" | "acting";

const UNSUITABLE_ELEMENT =
  /Element is not an? |Not a checkbox|Node is not an? |Input of type|Cannot type text into|Malformed value|Clicking the checkbox did not change/;

/**
 * What a page operation raised, as the reason the contract names. `sensitive` holds the
 * call's texts, which no failure may quote: a message that does is replaced.
 */
export function pageFailure(err: unknown, tab: Tab, phase: FailurePhase, sensitive: readonly string[]): BrowserFailure {
  if (err instanceof BrowserFailure) return err;
  const line = firstLine(err);
  const quoted = sensitive.some((text) => text !== "" && line.includes(text));
  const cause = quoted ? "The element did not take the given input." : line;
  if (/strict mode violation/.test(line)) return tab.failure("targetAmbiguous", "More than one element matches the target.");
  switch (phase) {
    case "locating":
      return tab.failure("targetInvalid", cause);
    case "navigating":
      return tab.failure("navigationFailed", cause);
    case "scripting":
      return tab.failure("scriptFailed", cause);
    case "acting":
      return tab.failure(UNSUITABLE_ELEMENT.test(line) ? "targetInvalid" : "other", cause);
  }
}

/** The first line of an error without the API call Playwright opens it with
 *  (`locator.fill: Error: …`). Its call log, which quotes what was typed, is dropped. */
function firstLine(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.split(/\r?\n/, 1)[0]!.replace(/^(?:[a-zA-Z]+\.)?[a-z][$a-zA-Z]*: /, "").replace(/^Error: /, "");
}
