import { manifestFragmentOf } from "@telorun/analyzer";

/** The shared retry-policy shape, drawn with its attempt count in its header. */
export function isRetryPolicy(prop: unknown): boolean {
  return manifestFragmentOf(prop) === "RetryPolicy";
}
