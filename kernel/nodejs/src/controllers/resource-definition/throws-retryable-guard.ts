import { misplacedRetryableCodes, throwsRetryableInvalidMessage, type DefResolver } from "@telorun/analyzer";
import type { ResourceDefinition } from "@telorun/sdk";
import { RuntimeError } from "@telorun/sdk";

/**
 * Refuse a definition marking a code `retryable: true` with no `repeated`
 * violation on its chain — the analyzer's rule (`THROWS_RETRYABLE_INVALID`),
 * read rather than restated. An abstract may mark its codes whatever its hazard.
 */
export function refuseMisplacedRetryable(def: ResourceDefinition, resolveDef: DefResolver): void {
  const codes = misplacedRetryableCodes(def, resolveDef);
  if (codes.length > 0) {
    throw new RuntimeError("ERR_THROWS_RETRYABLE_INVALID", throwsRetryableInvalidMessage(def, codes));
  }
}
