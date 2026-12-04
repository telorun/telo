import { restInputsProblems } from "@telorun/analyzer";
import { RuntimeError } from "@telorun/sdk";

/**
 * `restInputs` on a reference slot, refused when a kind or a named shape
 * registers, through the analyzer's reader — `telo check` reports the same
 * problems as `X_TELO_REF_INVALID_REST_INPUTS`, and this is what refuses them
 * in a dependency's schema, which the entry-scoped check never reports.
 */
export function refuseInvalidRestInputs(
  document: { kind: string; metadata?: { name?: unknown } },
  ownSchema: unknown,
): void {
  const [problem] = restInputsProblems(ownSchema);
  if (problem) {
    throw new RuntimeError(
      `ERR_${problem.code}`,
      `${document.kind} '${String(document.metadata?.name)}': ${problem.message}`,
    );
  }
}
