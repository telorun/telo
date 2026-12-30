import { isCancellationError, isInvokeError } from "@telorun/sdk";
import {
  ERR_METRICS_EXPRESSION_INVALID,
  ERR_METRICS_QUERY_TOO_LARGE,
  PromqlEvaluationError,
  PromqlSyntaxError,
  QueryTooLargeError,
  SourceLimitExceeded,
} from "@telorun/metrics";

/** The error types the Prometheus HTTP API names, and the status each travels with. */
export type ErrorType = "bad_data" | "execution" | "internal";

const STATUS: Record<ErrorType, number> = { bad_data: 400, execution: 422, internal: 500 };

export class ApiError extends Error {
  constructor(readonly errorType: ErrorType, message: string) {
    super(message);
  }
  get code(): string {
    return this.errorType;
  }
  get status(): number {
    return STATUS[this.errorType];
  }
}

export const badParameter = (name: string, message: string) => new ApiError("bad_data", `invalid parameter "${name}": ${message}`);

/** What a failure of the engine or a source is, in the API's terms; a cancellation passes through. */
export function apiErrorOf(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (isCancellationError(error)) throw error;
  if (error instanceof PromqlSyntaxError) return new ApiError("bad_data", error.message);
  if (error instanceof PromqlEvaluationError || error instanceof QueryTooLargeError || error instanceof SourceLimitExceeded) {
    return new ApiError("execution", error.message);
  }
  if (isInvokeError(error)) {
    if (error.code === ERR_METRICS_EXPRESSION_INVALID) return new ApiError("bad_data", error.message);
    if (error.code === ERR_METRICS_QUERY_TOO_LARGE) return new ApiError("execution", error.message);
  }
  return new ApiError("internal", error instanceof Error ? error.message : String(error));
}

/** A sample value as the API writes it: a string, with the non-finite ones spelled as PromQL does. */
export function sampleText(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "+Inf";
  if (value === -Infinity) return "-Inf";
  return String(value);
}

export const success = (data: unknown) => ({ status: "success", data });

export const failure = (error: ApiError) => ({ status: "error", errorType: error.errorType, error: error.message });
