import {
  formatDisplayMessage,
  isInvokeError,
  serializePattern,
  type TextRecord,
} from "@telorun/sdk";
import type { EntryFailure, FailureSubject, FailureExample, JsonValue, RunFailure } from "./site-store-contract.js";

/**
 * What a run records about a failing page: the code an admin acts on, its
 * subject, and the values its declared display message reads. Every value is
 * the crawl's own or bounded: never a body, markup, extracted value, header,
 * credential, URL userinfo or a foreign developer message.
 */

export const ERR_CRAWL_PAGE_DISALLOWED = "ERR_CRAWL_PAGE_DISALLOWED";
export const ERR_CRAWL_PAGE_NOT_FOUND = "ERR_CRAWL_PAGE_NOT_FOUND";
export const ERR_CRAWL_PAGE_FORBIDDEN = "ERR_CRAWL_PAGE_FORBIDDEN";
export const ERR_CRAWL_PAGE_RATE_LIMITED = "ERR_CRAWL_PAGE_RATE_LIMITED";
export const ERR_CRAWL_PAGE_SERVER_ERROR = "ERR_CRAWL_PAGE_SERVER_ERROR";
export const ERR_CRAWL_PAGE_STATUS_REFUSED = "ERR_CRAWL_PAGE_STATUS_REFUSED";
export const ERR_CRAWL_PAGE_TOO_LARGE = "ERR_CRAWL_PAGE_TOO_LARGE";
export const ERR_CRAWL_EXTRACTION_FAILED = "ERR_CRAWL_EXTRACTION_FAILED";
export const ERR_CRAWL_HANDLER_FAILED = "ERR_CRAWL_HANDLER_FAILED";
export const ERR_CRAWL_LINK_FILTER_FAILED = "ERR_CRAWL_LINK_FILTER_FAILED";
export const ERR_CRAWL_FETCH_FAILED = "ERR_CRAWL_FETCH_FAILED";
export const ERR_CRAWL_RENDER_FAILED = "ERR_CRAWL_RENDER_FAILED";
export const ERR_CRAWL_ROBOTS_UNREACHABLE = "ERR_CRAWL_ROBOTS_UNREACHABLE";
export const ERR_CRAWL_STATE_UNAVAILABLE = "ERR_CRAWL_STATE_UNAVAILABLE";
export const ERR_CRAWL_RUN_EMPTY = "ERR_CRAWL_RUN_EMPTY";
export const ERR_CRAWL_RUN_ABANDONED = "ERR_CRAWL_RUN_ABANDONED";

/** A URL is kept to this length. */
export const RECORDED_URL_MAX = 2048;
/** A value from outside the crawl — a handler's message, an error code — is kept to this length. */
export const FOREIGN_TEXT_MAX = 500;

const NO_SUBJECT: FailureSubject = { pageType: null, field: null, handler: null, status: null, reason: null, causeCode: null };

/** `text` cut to `max` code points. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  return Array.from(text).slice(0, max).join("");
}

/** A URL as a record keeps it: without userinfo, cut at 2,048 characters. */
export function recordedUrl(text: string): string {
  let shown = text;
  if (text.includes("@") && URL.canParse(text)) {
    const url = new URL(text);
    if (url.username !== "" || url.password !== "") {
      url.username = "";
      url.password = "";
      shown = url.href;
    }
  }
  return cut(shown, RECORDED_URL_MAX);
}

/** Where a failing page was found: the page that linked to it and the link's text. */
export interface FailingPage {
  /** The site's name. */
  readonly name: string;
  readonly run: string;
  /** The page's URL text. */
  readonly url: string;
  readonly referrer: string | null;
  readonly linkText: string | null;
}

/** The failure of a page under `code`: its subject members, the handler's own message when it gave one, and its display values. */
export function pageFailure(
  page: FailingPage,
  code: string,
  values: Record<string, JsonValue>,
  subject: Partial<FailureSubject> = {},
  displayMessage: string | null = null,
): EntryFailure {
  const url = recordedUrl(page.url);
  return {
    code,
    ...NO_SUBJECT,
    ...subject,
    referrer: page.referrer === null ? null : recordedUrl(page.referrer),
    linkText: page.linkText === null ? null : cut(page.linkText, FOREIGN_TEXT_MAX),
    displayMessage,
    data: { name: page.name, run: page.run, url, ...values },
  };
}

/** The failure a refused status records, by its class. */
export function statusFailure(page: FailingPage, status: number, userAgent: string): EntryFailure {
  if (status === 404 || status === 410) return pageFailure(page, ERR_CRAWL_PAGE_NOT_FOUND, { status });
  if (status === 401 || status === 403 || status === 407) return pageFailure(page, ERR_CRAWL_PAGE_FORBIDDEN, { status, userAgent });
  if (status === 429) return pageFailure(page, ERR_CRAWL_PAGE_RATE_LIMITED, {});
  if (status >= 500 && status <= 599) return pageFailure(page, ERR_CRAWL_PAGE_SERVER_ERROR, { status });
  return pageFailure(page, ERR_CRAWL_PAGE_STATUS_REFUSED, { status }, { status });
}

/** The reason a fetch failed, from the network failure behind it. */
export function fetchReason(code: string, data: unknown): string {
  if (code === "ERR_NETWORK_TIMEOUT") return "timeout";
  const reason = (data as { reason?: unknown } | null | undefined)?.reason;
  return typeof reason === "string" ? reason : "other";
}

/** The code a handler's failure reports: its own, else the name of what was thrown. */
export function causeCodeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code === "string") return cut(code, FOREIGN_TEXT_MAX);
  return cut(err instanceof Error ? err.name : "UnknownError", FOREIGN_TEXT_MAX);
}

/** A failure's own display message, formatted in its own language with its data and cut at 500; undefined when it carries none. */
export function ownDisplayMessage(err: unknown): { text: string; lang: string } | undefined {
  if (!isInvokeError(err) || err.displayMessage === undefined) return undefined;
  const record = err.displayMessage;
  return { text: cut(formatDisplayMessage(record, err.data), FOREIGN_TEXT_MAX), lang: record.lang };
}

/** Text already formatted, as a record no catalog translates. */
export function formattedRecord(text: string, lang: string): TextRecord {
  return { text: serializePattern([text]), context: null, lang, computed: true };
}

/** The dotted path of a field inside `fields`, resolved to the selector that reads it. */
export function selectorOf(fields: Readonly<Record<string, { selector: string; fields?: Readonly<Record<string, unknown>> }>>, path: string): string | undefined {
  let level: Readonly<Record<string, unknown>> | undefined = fields;
  let selector: string | undefined;
  for (const name of path.split(".")) {
    const field = level?.[name] as { selector: string; fields?: Readonly<Record<string, unknown>> } | undefined;
    if (!field) return undefined;
    selector = field.selector;
    level = field.fields;
  }
  return selector;
}

/** How a display message is read for a code and its values. */
export type DisplayMessageOf = (code: string, data: unknown) => TextRecord;

/** A failure group as a run answers it: its display message read from its code and its first page's values. */
export function failureView(failure: RunFailure, displayMessage: DisplayMessageOf): Record<string, unknown> {
  return {
    code: failure.code,
    pageType: failure.pageType,
    field: failure.field,
    handler: failure.handler,
    status: failure.status,
    reason: failure.reason,
    causeCode: failure.causeCode,
    pages: failure.pages,
    displayMessage: displayMessage(failure.code, failure.data),
    data: failure.data,
    examples: failure.examples.map((example) => exampleView(failure.code, example, displayMessage)),
  };
}

function exampleView(code: string, example: FailureExample, displayMessage: DisplayMessageOf): Record<string, unknown> {
  const own = example.displayMessage;
  const lang = (example.data as { displayLang?: unknown } | null)?.displayLang;
  return {
    url: example.url,
    referrer: example.referrer,
    pageType: example.pageType,
    linkText: example.linkText,
    displayMessage:
      own === null ? displayMessage(code, example.data) : formattedRecord(own, typeof lang === "string" ? lang : "und"),
    data: example.data,
  };
}
