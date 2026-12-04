import { outputToProblems } from "@telorun/analyzer";
import { RuntimeError, type ResourceContext } from "@telorun/sdk";

/**
 * `outputTo` on a reference slot, refused when a kind or a named shape
 * registers, through the analyzer's reader — `telo check` reports the same
 * problems as `X_TELO_REF_INVALID_OUTPUT_TO`, and this is what refuses them in
 * a dependency's schema, which no load's analysis of the consumer reaches.
 */
export function refuseInvalidOutputTo(
  document: { kind: string; metadata?: { name?: unknown } },
  ownSchema: unknown,
  ctx: Pick<ResourceContext, "lookupSchema">,
): void {
  const [problem] = outputToProblems(
    ownSchema,
    `${document.kind} '${String(document.metadata?.name)}'`,
    "schema",
    (id) => ctx.lookupSchema(id) as Record<string, any> | undefined,
  );
  if (problem) {
    throw new RuntimeError(`ERR_${problem.code}`, `${problem.message} (at '${problem.path}')`);
  }
}
