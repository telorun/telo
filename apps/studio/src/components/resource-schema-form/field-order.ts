import type { JsonSchemaProperty } from "./types";

/**
 * The fields a form draws, in the order it draws them: required ones first, the
 * rest as the schema lists them. A field its schema deprecates, or marks
 * `readOnly` (written by a tool, never an author), is drawn only while it holds
 * a value, so a manifest still carrying one can see and remove it and a new
 * one is never invited to write it.
 */
export function orderedFields<T extends { name: string; prop: JsonSchemaProperty }>(
  fields: readonly T[],
  required: ReadonlySet<string>,
  values: Record<string, unknown> | undefined,
): T[] {
  const shown = fields.filter(
    ({ name, prop }) =>
      (prop.deprecated !== true && prop.readOnly !== true) || values?.[name] !== undefined,
  );
  return [
    ...shown.filter(({ name }) => required.has(name)),
    ...shown.filter(({ name }) => !required.has(name)),
  ];
}
