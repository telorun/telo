import { OciUnreachableError, registryReplyOf } from "@telorun/oci-client";
import { sourceFailureOf, type GraphLoadError } from "@telorun/analyzer";
import { ERR_NETWORK_TIMEOUT, ERR_NETWORK_UNREACHABLE, networkCauseCode, networkFailureReason } from "@telorun/sdk";
import { EXIT_TEMPORARY } from "./exit-status.js";

const MAX_CAUSE_DEPTH = 8;

const isTemporaryStatus = (status: number | undefined): boolean =>
  status !== undefined && (status === 429 || status >= 500);

/**
 * Whether `error` says only that a remote was temporarily unavailable: a host
 * that could not be reached, a request that timed out, or a reply of 429 / 5xx.
 * Read off the failures the transports already raise, along the cause chain. A
 * TLS refusal, a 404, an integrity mismatch or anything unclassified is terminal.
 */
export function isTemporaryFailure(error: unknown): boolean {
  let unreachable = false;
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < MAX_CAUSE_DEPTH; depth++) {
    const reply = registryReplyOf(current);
    if (reply) return isTemporaryStatus(reply.status);
    const failure = sourceFailureOf(current);
    if (failure?.sourceFailure === "refused") return isTemporaryStatus(failure.status);
    if (failure?.sourceFailure === "unreachable") {
      // A TLS refusal is reported as an unreachable source too; only its cause says which.
      if (networkFailureReason(networkCauseCode(current.cause)) === "tls") return false;
      unreachable = true;
    }
    const code = (current as { code?: unknown }).code;
    if (code === ERR_NETWORK_TIMEOUT) return true;
    if (code === ERR_NETWORK_UNREACHABLE || current instanceof OciUnreachableError) {
      if (code === ERR_NETWORK_UNREACHABLE) {
        const reason = (current as { data?: { reason?: unknown } }).data?.reason;
        if (reason === "tls") return false;
      } else if (networkFailureReason(networkCauseCode(current.cause)) === "tls") {
        return false;
      }
      unreachable = true;
    }
    current = current.cause;
  }
  return unreachable;
}

/** The exit status of a command whose only failure is `error`. */
export function failureStatus(error: unknown): number {
  return isTemporaryFailure(error) ? EXIT_TEMPORARY : 1;
}

/**
 * Whether a diagnostic reports an import whose host could not be reached. A
 * diagnostic carries no cause, so when the graph's own load failures are given
 * the one it came from decides — a TLS refusal is `unreachable` too and is not
 * temporary. Without a matching failure the diagnostic's `sourceFailure` stands.
 */
export function isTemporaryDiagnostic(
  diagnostic: { data?: unknown },
  loadErrors: readonly GraphLoadError[] = [],
): boolean {
  const data = diagnostic.data as { sourceFailure?: unknown; filePath?: unknown; path?: unknown } | undefined;
  const failure = data?.sourceFailure;
  if (failure !== "unreachable" && failure !== "refused") return false;
  const sources = loadErrors.filter(
    (e) =>
      (e.scope ? e.scope.path : e.alias !== undefined ? `imports.${e.alias}` : undefined) === data?.path &&
      (e.fromSource === undefined || e.fromSource === data?.filePath),
  );
  // A refusal says nothing about its status without the load error that carries it.
  if (failure === "refused" && sources.length === 0) return false;
  return sources.every((e) => isTemporaryFailure(e.error));
}

/** The exit status of a command refused by `diagnostics`: temporary only when
 *  there are some and every one is. */
export function diagnosticsStatus(
  diagnostics: readonly { data?: unknown }[],
  loadErrors: readonly GraphLoadError[] = [],
): number {
  return diagnostics.length > 0 && diagnostics.every((d) => isTemporaryDiagnostic(d, loadErrors))
    ? EXIT_TEMPORARY
    : 1;
}
