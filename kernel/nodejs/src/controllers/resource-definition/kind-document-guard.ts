import { RuntimeError } from "@telorun/sdk";
import { extendsNotDeclarableProblem } from "@telorun/analyzer";

/**
 * The role roster's refusal of a `Telo.Definition` / `Telo.Abstract` document
 * whose `extends:` names a parent no module kind may extend —
 * `ERR_EXTENDS_NOT_DECLARABLE`.
 *
 * Raised where every resource is created, BEFORE its document is validated
 * against the built-in entry's schema, so a mistaken parent is ONE error naming
 * the roles a kind may extend. It reads what `telo check` reads
 * (`extendsNotDeclarableProblem`), so the static `EXTENDS_NOT_DECLARABLE` and
 * this refuse the same documents.
 */
export function refuseUndeclarableExtends(resource: Record<string, any>): void {
  if (resource?.kind !== "Telo.Definition" && resource?.kind !== "Telo.Abstract") return;
  const problem = extendsNotDeclarableProblem(resource.extends);
  if (!problem) return;
  throw new RuntimeError(
    `ERR_${problem.code}`,
    `${resource.kind} '${resource.metadata?.name}': ${problem.message}`,
  );
}
