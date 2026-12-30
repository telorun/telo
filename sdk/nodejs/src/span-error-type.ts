import { causeOf, MAX_CAUSE_DEPTH } from "./error-value.js";
import { isInvokeError } from "./invoke-error.js";

/** The runtime's own wrap of an uncoded failure that left a dispatch. */
const WRAP_CODE = "ERR_EXECUTION_FAILED";

/** `error.type` for a failure, on a span, a record or a metric point: its structured code,
 *  else its class name. The runtime's own wrap (`ERR_EXECUTION_FAILED`) is read through to
 *  the failure it holds; every other code is final. Low-cardinality by construction — never
 *  the message. The one rule every producer (the kernel's dispatches, a module's own spans)
 *  writes the attribute by: `kernel/specs/tracing.md` §3. */
export function errorTypeOf(err: unknown): string {
  const failure = beneathWraps(err);
  if (failure && typeof failure === "object") {
    const code = (failure as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
    if (failure instanceof Error && failure.name) return failure.name;
  }
  return "UnknownError";
}

function beneathWraps(err: unknown): unknown {
  const seen = new Set<unknown>();
  let current = err;
  while (isWrap(current) && seen.size < MAX_CAUSE_DEPTH) {
    const cause = causeOf(current);
    if (cause === undefined || seen.has(cause)) break;
    seen.add(current);
    current = cause;
  }
  return current;
}

function isWrap(err: unknown): boolean {
  return (err as { code?: unknown } | null | undefined)?.code === WRAP_CODE && !isInvokeError(err);
}
