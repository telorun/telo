import {
  type ConsoleLevel,
  DEFAULT_PAGE_LIMIT,
  type DriverInputs,
  type NetworkRequestEntry,
  type NetworkRequestPart,
  type OperationOutput,
} from "@telorun/playwright";
import { celDurationFromNanos } from "@telorun/sdk";
import { createHash } from "node:crypto";
import type { Request } from "playwright-core";
import { compiled } from "./page-operations.js";
import { LISTED_TEXT_LENGTH, type Tab } from "./tab.js";

/** From the most severe. */
const LEVELS: readonly ConsoleLevel[] = ["error", "warning", "info", "debug"];
const STATIC_RESOURCES = new Set(["image", "media", "font", "stylesheet", "script", "texttrack", "manifest"]);

export function listConsole(
  tab: Tab,
  lifetime: string,
  { level = "info", all = false, cursor, limit = DEFAULT_PAGE_LIMIT }: DriverInputs<"list-console-messages">,
): OperationOutput<"list-console-messages"> {
  const cursors = new Cursors(tab, lifetime, ["console", level, all]);
  const severity = LEVELS.indexOf(level);
  const from = cursors.position(cursor, all ? 0 : tab.document.consoleBefore);
  const { entries, next } = tab.console.page(from, limit, (message) => LEVELS.indexOf(message.level) <= severity);
  return { messages: entries.map(({ value }) => value), next: cursors.cursor(next) };
}

export function listRequests(
  tab: Tab,
  lifetime: string,
  { static: statics = false, filter, all = false, cursor, limit = DEFAULT_PAGE_LIMIT }: DriverInputs<"list-network-requests">,
): OperationOutput<"list-network-requests"> {
  const cursors = new Cursors(tab, lifetime, ["requests", statics, filter ?? null, all]);
  const matches = filter === undefined ? () => true : compiled(tab, filter);
  const from = cursors.position(cursor, all ? 0 : tab.document.requestsBefore);
  const { entries, next } = tab.requests.page(
    from,
    limit,
    (request) => (statics || !STATIC_RESOURCES.has(request.resourceType())) && matches(request.url()),
  );
  return { requests: entries.map(({ index, value }) => requestEntry(index, value)), next: cursors.cursor(next) };
}

export async function readRequest(
  tab: Tab,
  { index, part }: DriverInputs<"get-network-request">,
): Promise<OperationOutput<"get-network-request">> {
  const request = tab.requests.get(index!);
  if (!request) throw tab.failure("requestNotFound", `The tab sent no request ${index}, or it is no longer kept.`);
  const asked = (name: NetworkRequestPart): boolean => part === undefined || part === name;
  const response = request.existingResponse();
  const done = tab.finished.has(request);
  const { responseEnd } = request.timing();
  return {
    ...requestEntry(index!, request),
    duration: done && responseEnd >= 0 ? celDurationFromNanos(BigInt(Math.round(responseEnd * 1e6))) : null,
    requestHeaders: asked("request-headers") ? await request.allHeaders() : null,
    responseHeaders: asked("response-headers") && response ? await response.allHeaders() : null,
    requestBody: asked("request-body") ? bytes(request.postDataBuffer()) : null,
    responseBody: asked("response-body") && done && hasBody(request) ? bytes(await response!.body()) : null,
  };
}

function requestEntry(index: number, request: Request): NetworkRequestEntry {
  return {
    index,
    method: request.method(),
    url: request.url().slice(0, LISTED_TEXT_LENGTH),
    resourceType: request.resourceType(),
    status: request.existingResponse()?.status() ?? null,
    failure: request.failure()?.errorText ?? null,
  };
}

/** Whether a finished request was answered with a body a browser keeps. */
function hasBody(request: Request): boolean {
  const status = request.existingResponse()?.status();
  return status !== undefined && !request.failure() && !request.redirectedTo() && status >= 200 && status !== 204 && status !== 304;
}

function bytes(content: Buffer | null): Uint8Array | null {
  return content && new Uint8Array(content);
}

/** Cursors of one listing: a position that holds for its tab, filters and browser only. */
class Cursors {
  private readonly binding: string;

  constructor(
    private readonly tab: Tab,
    lifetime: string,
    filters: readonly unknown[],
  ) {
    this.binding = createHash("sha256").update(JSON.stringify([lifetime, tab.id, ...filters])).digest("base64url").slice(0, 16);
  }

  position(cursor: string | undefined, start: number): number {
    if (cursor === undefined) return start;
    const [binding, position = ""] = cursor.split(".");
    if (binding === this.binding && /^\d{1,15}$/.test(position)) return Number(position);
    throw this.tab.failure("cursorInvalid", "The cursor belongs to another tab, other filters or an earlier browser.");
  }

  cursor(position: number | null): string | null {
    return position === null ? null : `${this.binding}.${position}`;
  }
}
