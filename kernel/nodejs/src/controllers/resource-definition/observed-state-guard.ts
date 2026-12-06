import { observedStateFactsOf, observedStateProblem, type DefResolver } from "@telorun/analyzer";
import type { ResourceDefinition } from "@telorun/sdk";
import { RuntimeError } from "@telorun/sdk";

/**
 * A kind document's observed state, judged when it registers — `telo check`'s
 * `OBSERVED_STATE_UNREPORTED` / `OBSERVED_STATE_UNDECLARED`, through the same
 * reader, so a dependency's kind is refused for everyone importing it. Both
 * meta-controllers refuse here: a `status:` on a kind whose role is never
 * dispatched, and a templated kind's `observed:` against its `status:`.
 */
export function refuseUnreportableObservedState(definition: ResourceDefinition, resolve: DefResolver): void {
  const problem = observedStateProblem(
    definition,
    observedStateFactsOf(definition, resolve),
    `${definition.kind}/${definition.metadata?.name}`,
  );
  if (problem) throw new RuntimeError(`ERR_${problem.code}`, problem.message);
}
