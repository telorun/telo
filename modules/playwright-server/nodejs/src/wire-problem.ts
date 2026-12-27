import {
  ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE,
  ERR_PLAYWRIGHT_CONTENT_TOO_LARGE,
  ERR_PLAYWRIGHT_EGRESS_DENIED,
  ERR_PLAYWRIGHT_HOST_OVERLOADED,
  ERR_PLAYWRIGHT_HOST_REFUSED,
  ERR_PLAYWRIGHT_HOST_UNREACHABLE,
  ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE,
  ERR_PLAYWRIGHT_OPERATION_FAILED,
  ERR_PLAYWRIGHT_ORIGIN_REFUSED,
  ERR_PLAYWRIGHT_OUTCOME_UNKNOWN,
  ERR_PLAYWRIGHT_RUN_CODE_DISABLED,
  ERR_PLAYWRIGHT_SESSION_CONFLICT,
  ERR_PLAYWRIGHT_SESSION_DIVERGED,
  ERR_PLAYWRIGHT_SESSION_LIMIT,
  ERR_PLAYWRIGHT_SESSION_LOST,
  ERR_PLAYWRIGHT_SESSION_MISDIRECTED,
  ERR_PLAYWRIGHT_SESSION_NOT_FOUND,
  ERR_PLAYWRIGHT_SESSION_OVERLOADED,
  ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE,
} from "@telorun/playwright";
import { ERR_INPUT_INVALID, isInvokeError, writePlainJson } from "@telorun/sdk";

/** One response of the wire. */
export interface WireAnswer {
  status: number;
  /** Absent for an answer with no body. */
  mediaType?: string;
  body?: string | Buffer;
}

/** The status each failure is answered under; normative in docs/wire.md. */
const STATUSES: Readonly<Record<string, number>> = {
  [ERR_INPUT_INVALID]: 400,
  [ERR_PLAYWRIGHT_ORIGIN_REFUSED]: 403,
  [ERR_PLAYWRIGHT_EGRESS_DENIED]: 403,
  [ERR_PLAYWRIGHT_RUN_CODE_DISABLED]: 403,
  [ERR_PLAYWRIGHT_SESSION_NOT_FOUND]: 404,
  [ERR_PLAYWRIGHT_SESSION_DIVERGED]: 409,
  [ERR_PLAYWRIGHT_SESSION_CONFLICT]: 409,
  [ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE]: 409,
  [ERR_PLAYWRIGHT_SESSION_LOST]: 410,
  [ERR_PLAYWRIGHT_SESSION_MISDIRECTED]: 421,
  [ERR_PLAYWRIGHT_SESSION_LIMIT]: 422,
  [ERR_PLAYWRIGHT_OPERATION_FAILED]: 422,
  [ERR_PLAYWRIGHT_CONTENT_TOO_LARGE]: 422,
  [ERR_PLAYWRIGHT_HOST_REFUSED]: 502,
  [ERR_PLAYWRIGHT_HOST_OVERLOADED]: 503,
  [ERR_PLAYWRIGHT_SESSION_OVERLOADED]: 503,
  [ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE]: 503,
  [ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE]: 503,
  [ERR_PLAYWRIGHT_HOST_UNREACHABLE]: 503,
  [ERR_PLAYWRIGHT_OUTCOME_UNKNOWN]: 504,
};

/** The problem a failure of the contract is answered as; undefined for any other error,
 *  which is the server's to answer. */
export function problemOf(err: unknown): WireAnswer | undefined {
  if (!isInvokeError(err)) return undefined;
  const status = STATUSES[err.code];
  if (status === undefined) return undefined;
  return {
    status,
    mediaType: "application/problem+json",
    body: writePlainJson({
      status,
      code: err.code,
      title: err.message,
      ...(err.data === undefined || err.data === null ? {} : { data: err.data }),
    }),
  };
}
