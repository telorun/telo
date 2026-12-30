import { InvokeError } from "@telorun/sdk";

export const ERR_JSON_MALFORMED = "ERR_JSON_MALFORMED";
export const ERR_JSON_FIELD_MISSING = "ERR_JSON_FIELD_MISSING";
export const ERR_JSON_FIELD_CONVERSION = "ERR_JSON_FIELD_CONVERSION";

/** The field a failure thrown here is about: its dotted path and its pointer as written. */
export interface FieldFailure {
  readonly field: string;
  readonly selector: string;
}

const failures = new WeakMap<InvokeError, FieldFailure>();

/** What `error` says about a field, when a field read threw it; else undefined. */
export function fieldFailureOf(error: unknown): FieldFailure | undefined {
  return error instanceof InvokeError ? failures.get(error) : undefined;
}

export function fieldError(
  code: string,
  failure: FieldFailure,
  message: string,
  data: Record<string, unknown>,
): InvokeError {
  const error = new InvokeError(code, message, data);
  failures.set(error, failure);
  return error;
}

export function malformed(message: string): InvokeError {
  return new InvokeError(ERR_JSON_MALFORMED, message);
}
