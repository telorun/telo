import { schemaExpressionAnnotationProblems } from "@telorun/analyzer";
import { RuntimeError } from "@telorun/sdk";

/**
 * `ERR_SYNTHESIZED_SCHEMA_INVALID` / `ERR_PROPERTY_NAME_OF_INVALID` — a schema
 * whose `x-telo-synthesized-schema` or `x-telo-property-name-of` cannot be read,
 * refused where the kind or the named shape registers, by the reader `telo
 * check` reports `SYNTHESIZED_SCHEMA_INVALID` / `PROPERTY_NAME_OF_INVALID` with.
 * A dependency's kind or shape, outside the consumer's entry-scoped check, is
 * refused here.
 */
export function refuseSchemaExpressionAnnotations(
  owner: string,
  name: string,
  schema: unknown,
  shapes: (id: string) => Record<string, any> | undefined,
  rootIsResource: boolean,
): void {
  if (!schema || typeof schema !== "object") return;
  const [problem] = schemaExpressionAnnotationProblems(name, schema as Record<string, any>, shapes, rootIsResource);
  if (problem) throw new RuntimeError(`ERR_${problem.code}`, `${owner} ${problem.message}`);
}
