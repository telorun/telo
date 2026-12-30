import type { MessageValue } from "@telorun/message-format";
import { problemOf } from "./problem-details.js";
import type { Say } from "./texts.js";

/** One of the renderer's own texts, by key, with the values it is formatted with. */
export interface OwnText {
  key: string;
  values?: Readonly<Record<string, MessageValue>>;
}

/** A failure the renderer shows as an `error` node, under its code. `text`,
 *  when present, is what the message says in the application's language;
 *  `message` is what stands for it before the application's texts are known. */
export class UiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly text?: OwnText,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface ErrorSpec {
  type: "error";
  code: string;
  message: string;
  text?: OwnText;
  /** What the server answered with; absent when nothing did. */
  status?: number;
}

/** Statuses saying the viewer may no longer see what was read, or that it is gone. */
const WITHDRAWING: readonly number[] = [401, 403, 404, 410];

/** Whether a read that failed with `status` takes what it read before off the page, until an answer comes. */
export const withdraws = (status: number | undefined): boolean => status !== undefined && WITHDRAWING.includes(status);

/** Whether what a source answered before stays on show beside a read of it that failed: it answered the same question, and the failure does not take it off the page. */
export const standsBeside = (failure: { status?: number }, sameQuestion: boolean): boolean => sameQuestion && !withdraws(failure.status);

export function errorSpec(error: unknown, fallbackCode: string): ErrorSpec {
  if (error instanceof UiError) {
    return { type: "error", code: error.code, message: error.message, ...(error.text ? { text: error.text } : {}), ...(error.status === undefined ? {} : { status: error.status }) };
  }
  return { type: "error", code: fallbackCode, message: error instanceof Error ? error.message : String(error) };
}

/** The code and text a failed status stands for when its body names neither. */
function statusFailure(status: number): { code: string; text: OwnText } {
  if (status === 401) return { code: "ERR_UI_UNAUTHORIZED", text: { key: "requestUnauthorized" } };
  if (status === 403) return { code: "ERR_UI_FORBIDDEN", text: { key: "requestForbidden" } };
  if (status === 412) return { code: "ERR_UI_PRECONDITION_FAILED", text: { key: "requestPreconditionFailed" } };
  return { code: "ERR_UI_REQUEST_FAILED", text: { key: "requestFailedStatus", values: { status } } };
}

/**
 * What a response that is not a success means: its problem's `code` and
 * `detail` where it gives them, else what the status stands for — 401 and 403
 * with codes of their own, anything else a failed request.
 */
export async function responseError(response: Response): Promise<UiError> {
  let body: unknown;
  try {
    body = await response.clone().json();
  } catch {
    // The body is not JSON; the status alone is the report.
  }
  const problem = problemOf(body);
  const fallback = statusFailure(response.status);
  const code = problem.code ?? fallback.code;
  return problem.detail !== undefined
    ? new UiError(code, problem.detail, undefined, response.status)
    : new UiError(code, String(response.status), fallback.text, response.status);
}

/** A request that got no response at all. */
export function networkError(error: unknown): UiError {
  if (error instanceof UiError) return error;
  const reason = error instanceof Error ? error.message : String(error);
  return new UiError("ERR_UI_REQUEST_FAILED", reason, { key: "requestFailed", values: { reason } });
}

/** What a request that did not succeed reads as: `status` absent when nothing
 *  answered, `code` and `message` the problem's `code` and `detail`. */
export interface RequestError {
  status?: number;
  code?: string;
  message?: string;
}

/** A response that is not a success, read with the body it carried: the
 *  problem's `code` and `detail` where it gives them, else what the status means. */
export function requestErrorOf(status: number, body: unknown, say: Say): RequestError {
  const problem = problemOf(body);
  const fallback = statusFailure(status);
  return {
    status,
    code: problem.code ?? fallback.code,
    message: problem.detail ?? say(fallback.text.key, fallback.text.values),
  };
}

/** A request that got no answer at all. */
export function unansweredError(error: unknown, say: Say): RequestError {
  // A request the page refused to send says why under its own code.
  if (error instanceof UiError) return { code: error.code, message: error.text ? say(error.text.key, error.text.values) : error.message };
  return {
    code: "ERR_UI_REQUEST_FAILED",
    message: say("requestFailed", { reason: error instanceof Error ? error.message : String(error) }),
  };
}

/** A write dropped unsent, because a write it was held behind was refused or ended with no known outcome: no status, since nothing was asked. */
export function notSentError(say: Say): RequestError {
  return { code: "ERR_UI_REQUEST_NOT_SENT", message: say("requestNotSent") };
}

/** The same, drawn as an `error` node. */
export function notSentSpec(say: Say): ErrorSpec {
  return { type: "error", code: "ERR_UI_REQUEST_NOT_SENT", message: say("requestNotSent"), text: { key: "requestNotSent" } };
}

/** What `error` holds where a request failed, `Ui.RequestError`'s shape: the status is an integer. */
export const REQUEST_ERROR_SCHEMA = {
  type: "object",
  properties: { status: { type: "integer" }, code: { type: "string" }, message: { type: "string" } },
} as const;
