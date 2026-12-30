import { isCancellationError, isInvokeError } from "@telorun/sdk";

/** What a request is answered with. A body-less answer sends nothing. */
export interface Answer {
  status: number;
  body?: unknown;
  /** How the body is written; JSON by default. */
  problem?: boolean;
}

/** A request refused for its own sake, before or beside any operation. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = "ERR_INPUT_INVALID",
    readonly data?: unknown,
  ) {
    super(message);
  }
}

const REASONS: Record<number, string> = {
  400: "Bad Request",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  422: "Unprocessable Content",
  500: "Internal Server Error",
  501: "Not Implemented",
};

/** The status each code an operation raises travels with; any other failure is a 500. */
const STATUS: Record<string, number> = {
  ERR_INPUT_INVALID: 400,
  SILENCE_INVALID: 400,
  SILENCE_NOT_FOUND: 404,
  ALERT_NOT_FOUND: 404,
  ACKNOWLEDGEMENT_UNSUPPORTED: 501,
};

export interface Failure {
  status: number;
  code: string;
  message: string;
  data?: unknown;
}

/** What a failure is, in the API's terms; a cancellation passes through. */
export function failureOf(error: unknown, statuses: Record<string, number> = STATUS): Failure {
  if (error instanceof Refusal) return { status: error.status, code: error.code, message: error.message, data: error.data };
  if (isCancellationError(error)) throw error;
  if (isInvokeError(error)) {
    return { status: statuses[error.code] ?? 500, code: error.code, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) };
  }
  return { status: 500, code: "ERR_INTERNAL", message: error instanceof Error ? error.message : String(error) };
}

/** Whether the API has an answer of its own for the error, rather than the one a crash gets. */
export function isClassified(error: unknown): boolean {
  return error instanceof Refusal || (isInvokeError(error) && STATUS[error.code] !== undefined);
}

/** An RFC 9457 problem as the HTTP server writes its own: `type`, `title`, `status`, `code`, `data`. */
export function problemOf(failure: Failure): Answer {
  return {
    status: failure.status,
    problem: true,
    body: {
      type: "about:blank",
      ...(REASONS[failure.status] === undefined ? {} : { title: REASONS[failure.status] }),
      status: failure.status,
      ...(failure.status < 500 ? { detail: failure.message } : {}),
      code: failure.code,
      ...(failure.data === undefined ? {} : { data: failure.data }),
    },
  };
}
