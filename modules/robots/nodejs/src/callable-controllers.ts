import {
  InvokeError,
  isUrlValue,
  readUrlText,
  writeUrlText,
  type CelDuration,
  type FunctionController,
  type ResourceManifest,
  type UrlValue,
} from "@telorun/sdk";
import { delayFor, isAllowed, productToken } from "./match.js";
import type { Rules } from "./rules.js";

const ERR_ROBOTS_URL_INVALID = "ERR_ROBOTS_URL_INVALID";
const ERR_ROBOTS_USER_AGENT_INVALID = "ERR_ROBOTS_USER_AGENT_INVALID";

function tokenOf(userAgent: string, fn: string): string {
  const token = productToken(userAgent);
  if (token === "") {
    throw new InvokeError(
      ERR_ROBOTS_USER_AGENT_INVALID,
      `Robots.${fn}: the user agent names no product token (letters, '-' and '_').`,
    );
  }
  return token;
}

/** The path and query a rule is matched against, as the WHATWG parser writes them. */
function targetOf(url: UrlValue | string): string {
  let text: string;
  if (isUrlValue(url)) text = writeUrlText(url);
  else {
    const reading = readUrlText(url);
    if ("refusal" in reading) {
      throw new InvokeError(ERR_ROBOTS_URL_INVALID, `Robots.allows: the text is not a URL: ${reading.refusal}.`);
    }
    text = url;
  }
  const parsed = new URL(text);
  return parsed.pathname + parsed.search;
}

export const Allows: FunctionController<ResourceManifest, { rules: Rules; userAgent: string; url: UrlValue | string }, boolean> = {
  create() {
    return { call: ({ rules, userAgent, url }) => isAllowed(rules, tokenOf(userAgent, "allows"), targetOf(url)) };
  },
};

export const CrawlDelay: FunctionController<ResourceManifest, { rules: Rules; userAgent: string }, CelDuration | null> = {
  create() {
    return { call: ({ rules, userAgent }) => delayFor(rules, tokenOf(userAgent, "crawlDelay")) };
  },
};
