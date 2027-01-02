import { isInvokeError } from "@telorun/sdk";

/** Whether a dispatched operation failed with this declared code. */
export function failedWith(err: unknown, code: string): boolean {
  return isInvokeError(err) && err.code === code;
}
