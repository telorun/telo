import { retryableMarkProblems, type DefResolver } from "@telorun/analyzer";
import type { ResourceDefinition } from "@telorun/sdk";
import { RuntimeError } from "@telorun/sdk";

/**
 * Refuse a definition whose `retryable` marks mean nothing: `true` with no
 * `repeated` violation on its chain, or a code an ancestor marks the other way —
 * the analyzer's rule (`THROWS_RETRYABLE_INVALID`), read rather than restated.
 */
export function refuseInvalidRetryableMarks(def: ResourceDefinition, resolveDef: DefResolver): void {
  const [problem] = retryableMarkProblems(def, resolveDef);
  if (problem) throw new RuntimeError("ERR_THROWS_RETRYABLE_INVALID", problem.message);
}
