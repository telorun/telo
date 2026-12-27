import { InvokeError } from "@telorun/sdk";
import type { OperationName } from "./operation-contract.js";

export const ERR_PLAYWRIGHT_SESSION_NOT_FOUND = "ERR_PLAYWRIGHT_SESSION_NOT_FOUND";
export const ERR_PLAYWRIGHT_SESSION_LOST = "ERR_PLAYWRIGHT_SESSION_LOST";
export const ERR_PLAYWRIGHT_SESSION_DIVERGED = "ERR_PLAYWRIGHT_SESSION_DIVERGED";
export const ERR_PLAYWRIGHT_SESSION_LIMIT = "ERR_PLAYWRIGHT_SESSION_LIMIT";
export const ERR_PLAYWRIGHT_SESSION_OVERLOADED = "ERR_PLAYWRIGHT_SESSION_OVERLOADED";
export const ERR_PLAYWRIGHT_SESSION_MISDIRECTED = "ERR_PLAYWRIGHT_SESSION_MISDIRECTED";
export const ERR_PLAYWRIGHT_SESSION_CONFLICT = "ERR_PLAYWRIGHT_SESSION_CONFLICT";
/** Recorded on a session's journal key by a stopping host; never raised to a caller. */
export const ERR_PLAYWRIGHT_SESSION_RELEASED = "ERR_PLAYWRIGHT_SESSION_RELEASED";
export const ERR_PLAYWRIGHT_HOST_OVERLOADED = "ERR_PLAYWRIGHT_HOST_OVERLOADED";
export const ERR_PLAYWRIGHT_HOST_UNREACHABLE = "ERR_PLAYWRIGHT_HOST_UNREACHABLE";
export const ERR_PLAYWRIGHT_HOST_REFUSED = "ERR_PLAYWRIGHT_HOST_REFUSED";
export const ERR_PLAYWRIGHT_HOST_ABI_UNSUPPORTED = "ERR_PLAYWRIGHT_HOST_ABI_UNSUPPORTED";
export const ERR_PLAYWRIGHT_OUTCOME_UNKNOWN = "ERR_PLAYWRIGHT_OUTCOME_UNKNOWN";
export const ERR_PLAYWRIGHT_OPERATION_FAILED = "ERR_PLAYWRIGHT_OPERATION_FAILED";
export const ERR_PLAYWRIGHT_CONTENT_TOO_LARGE = "ERR_PLAYWRIGHT_CONTENT_TOO_LARGE";
export const ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE = "ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE";
export const ERR_PLAYWRIGHT_ORIGIN_REFUSED = "ERR_PLAYWRIGHT_ORIGIN_REFUSED";
export const ERR_PLAYWRIGHT_EGRESS_DENIED = "ERR_PLAYWRIGHT_EGRESS_DENIED";
export const ERR_PLAYWRIGHT_RUN_CODE_DISABLED = "ERR_PLAYWRIGHT_RUN_CODE_DISABLED";
export const ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE = "ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE";
export const ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE = "ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE";
export const ERR_PLAYWRIGHT_ENCRYPTION_KEY_MISSING = "ERR_PLAYWRIGHT_ENCRYPTION_KEY_MISSING";

/** Raised by `Playwright.RenderPage` alone. */
export const ERR_PLAYWRIGHT_RESPONSE_MISSING = "ERR_PLAYWRIGHT_RESPONSE_MISSING";

/** Why the browser could not do an operation (`data.reason` of `ERR_PLAYWRIGHT_OPERATION_FAILED`). */
export type OperationFailureReason =
  /** Something matched, but the operation did not finish in time. */
  | "timeout"
  /** Nothing matched in time. */
  | "targetNotFound"
  | "targetAmbiguous"
  | "targetInvalid"
  | "tabNotFound"
  | "requestNotFound"
  | "cursorInvalid"
  | "dialogOpen"
  | "noDialog"
  | "noFileChooser"
  | "navigationFailed"
  | "scriptFailed"
  | "other";

const CAUSE_LENGTH = 1024;

/** A failure's first line, cut to what error data and records may carry. */
export function causeLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]!.slice(0, CAUSE_LENGTH);
}

// No message names the session: it is a bearer id, and messages are logged. The id
// is in `data` alone.

export function sessionNotFound(session: string): InvokeError {
  return new InvokeError(ERR_PLAYWRIGHT_SESSION_NOT_FOUND, "No browser session has this id: it was never opened here, or it has ended.", { session });
}

export function sessionLost(session: string, why: string, cause?: unknown): InvokeError {
  return new InvokeError(
    ERR_PLAYWRIGHT_SESSION_LOST,
    `The browser session is lost and cannot be replayed: ${why}. Close it and open a new one.`,
    { session },
    cause === undefined ? undefined : { cause },
  );
}

export interface Divergence {
  step: number;
  operation: OperationName;
  cause: string;
}

export function sessionDiverged(session: string, { step, operation, cause }: Divergence): InvokeError {
  return new InvokeError(ERR_PLAYWRIGHT_SESSION_DIVERGED, `Replaying the session diverged at step ${step}. Close it and open a new one.`, {
    session,
    step,
    operation,
    cause,
  });
}

export function sessionLimit(session: string, limit: "maxSteps" | "maxUploadBytes"): InvokeError {
  return new InvokeError(ERR_PLAYWRIGHT_SESSION_LIMIT, `The session reached ${limit}; open a new one.`, { session, limit });
}

export function sessionOverloaded(session: string, maxQueued: number): InvokeError {
  return new InvokeError(
    ERR_PLAYWRIGHT_SESSION_OVERLOADED,
    `The session already has ${maxQueued} calls waiting. Nothing ran; retry.`,
    { session, maxQueued },
  );
}

export function sessionMisdirected(session: string, writerTimeoutMs: number): InvokeError {
  return new InvokeError(
    ERR_PLAYWRIGHT_SESSION_MISDIRECTED,
    `The session's holder was heard from less than the journal's writerTimeout (${writerTimeoutMs / 1000}s) ago. Nothing ran; retry, or close the session and open a new one.`,
    { session },
  );
}

export function sessionConflict(session: string, why: "options" | "ended"): InvokeError {
  return new InvokeError(
    ERR_PLAYWRIGHT_SESSION_CONFLICT,
    why === "options" ? "The session exists with other options." : "A session with this id has already ended.",
    { session },
  );
}

export function hostOverloaded(maxSessions: number): InvokeError {
  return new InvokeError(ERR_PLAYWRIGHT_HOST_OVERLOADED, `The host already holds ${maxSessions} browser sessions. Nothing ran; retry.`, {
    maxSessions,
  });
}

export function journalUnavailable(session: string, cause?: unknown): InvokeError {
  return new InvokeError(
    ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE,
    "The session's journal could not be reached. Nothing ran; retry.",
    { session },
    cause === undefined ? undefined : { cause },
  );
}

export function snapshotRefStale(session: string, target: string): InvokeError {
  return new InvokeError(
    ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE,
    "The snapshot reference is not in the tab's latest snapshot, or predates a replay; take a new snapshot.",
    { session, target },
  );
}

export function originRefused(origin: string): InvokeError {
  return new InvokeError(ERR_PLAYWRIGHT_ORIGIN_REFUSED, `${origin} is not an allowed origin.`, { origin });
}

/** `url` is what the page was led to. Any credentials in it are replaced, and the address
 *  its host resolved to is not the caller's to know. */
export function egressDenied(url: string): InvokeError {
  const { hostname: host } = new URL(url);
  return new InvokeError(ERR_PLAYWRIGHT_EGRESS_DENIED, `The browser may not connect to '${host}'; the \`egress\` of its host lists the destinations it may.`, {
    url: url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, "$1***@"),
    host,
  });
}

export function browserUnavailable(message: string, cause?: unknown): InvokeError {
  return new InvokeError(ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE, message, undefined, cause === undefined ? undefined : { cause });
}

/** `open-session` is `Playwright.RenderPage`'s alone: opening is no {@link OperationName}. */
export function operationFailed(
  where: { session: string; tab: string | null; operation: OperationName | "open-session" },
  reason: OperationFailureReason,
  causeText: string,
  cause?: unknown,
): InvokeError {
  const line = causeLine(causeText);
  return new InvokeError(
    ERR_PLAYWRIGHT_OPERATION_FAILED,
    `The browser could not ${where.operation} (${reason}): ${line}`,
    { session: where.session, tab: where.tab, operation: where.operation, reason, cause: line },
    cause === undefined ? undefined : { cause },
  );
}

export function contentTooLarge(session: string, operation: OperationName, maxBytes: number): InvokeError {
  return new InvokeError(ERR_PLAYWRIGHT_CONTENT_TOO_LARGE, `The answer of ${operation} is larger than ${maxBytes} bytes; raise maxBytes.`, {
    session,
    operation,
    maxBytes,
  });
}

export function outcomeUnknown(session: string, why: string, cause?: unknown): InvokeError {
  return new InvokeError(
    ERR_PLAYWRIGHT_OUTCOME_UNKNOWN,
    `Whether the browser ran the call is unknown: ${why}.`,
    { session },
    cause === undefined ? undefined : { cause },
  );
}

/** `why` completes "No connection to the browser host was made: …". */
export function hostUnreachable(session: string, why: string, cause?: unknown): InvokeError {
  return new InvokeError(
    ERR_PLAYWRIGHT_HOST_UNREACHABLE,
    `No connection to the browser host was made: ${why}. Nothing ran; retry.`,
    { session },
    cause === undefined ? undefined : { cause },
  );
}

export function hostRefused(session: string, status: number): InvokeError {
  return new InvokeError(
    ERR_PLAYWRIGHT_HOST_REFUSED,
    `The browser host's server refused the request (HTTP ${status}). Nothing ran; check the address and the credentials.`,
    { session, status },
  );
}

export function runCodeDisabled(): InvokeError {
  return new InvokeError(ERR_PLAYWRIGHT_RUN_CODE_DISABLED, "Code execution is not enabled on this server.");
}

export function responseMissing(url: string): InvokeError {
  return new InvokeError(ERR_PLAYWRIGHT_RESPONSE_MISSING, "The page loaded without a response, so it has no status to answer.", { url });
}

/** `described` names the host as its author wrote it (`Pw.Host "browser"`). */
export function encryptionKeyMissing(described: string): InvokeError {
  return new InvokeError(
    ERR_PLAYWRIGHT_ENCRYPTION_KEY_MISSING,
    `${described} sets \`journal\` but no encryption key is available; set TELO_HOST_SECRET_SEED.`,
  );
}

/** What a stopping host records on each session's journal key. */
export function sessionReleased(): InvokeError {
  return new InvokeError(ERR_PLAYWRIGHT_SESSION_RELEASED, "The host holding the browser session stopped.");
}
