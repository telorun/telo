import { isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { isCanvasDrawn } from "./canvas-drawn";
import { inferType, isPickableRefSlot, isSchemaFragmentSlot } from "./field-control";
import { orderedFields } from "./field-order";
import { isOneOfVariantSchema } from "./oneof-variant-field";
import { resolveField, type SchemaScope } from "./schema-scope";
import type { JsonSchemaProperty } from "./types";
import { isValueOrReferenceSlot } from "./value-or-reference-field";

/** Columns drawn beside the key; the rest of an entry is in its details. */
export const MAX_GRID_COLUMNS = 4;

const CELL_TYPES = new Set(["string", "number", "integer", "boolean"]);

export interface GridColumn {
  name: string;
  title: string;
  description?: string;
  required: boolean;
  /** A checkbox column: its header and cells are centred over each other. */
  centered: boolean;
}

/** A member a cell shows as a chip rather than its control: one written with a
 *  value tag. A reference is the control's own value. */
export function isTagChip(value: unknown): boolean {
  return isTaggedSentinel(value) && !isRefSentinel(value);
}

/** Whether a member fits in a table cell: a scalar, an enum, or a choice between
 *  a value and a reference. Anything with a shape of its own (an object, a list,
 *  a union of shapes, a code widget, author-written schema) is for the details. */
function fitsCell(written: JsonSchemaProperty, scope: SchemaScope): boolean {
  if (isCanvasDrawn(written)) return false;
  const field = resolveField(written, scope);
  if (field.problem) return false;
  const prop = field.prop;
  if (isSchemaFragmentSlot(prop) || prop["x-telo-widget"] !== undefined) return false;
  if (isValueOrReferenceSlot(prop)) return true;
  if (isPickableRefSlot(prop) || prop.oneOf || prop.anyOf) return false;
  return (typeof prop.type === "string" && CELL_TYPES.has(prop.type)) || Array.isArray(prop.enum);
}

/**
 * The columns a map of records is drawn with, or null when it is not one.
 *
 * A map whose value is an object with declared members is a table: one row per
 * entry, the required members first and the rest in the order the schema lists
 * them, up to {@link MAX_GRID_COLUMNS}. Read from the schema's shape alone, so
 * any such map is drawn the same way.
 */
export function mapGridColumns(value: JsonSchemaProperty, scope: SchemaScope): GridColumn[] | null {
  const resolved = resolveField(value, scope);
  const prop = resolved.prop;
  if (resolved.problem || !prop.properties || inferType(prop) !== "object") return null;
  if (prop.oneOf || prop.anyOf || isSchemaFragmentSlot(prop) || isOneOfVariantSchema(prop)) return null;
  const required = new Set(prop.required ?? []);
  const cellScope = { ...scope, root: resolved.root };
  const members = Object.entries(prop.properties).map(([name, written]) => ({ name, prop: written }));
  const columns = orderedFields(members, required, undefined)
    .filter(({ prop: written }) => fitsCell(written, cellScope))
    .slice(0, MAX_GRID_COLUMNS)
    .map(({ name, prop: written }): GridColumn => {
      const field = resolveField(written, cellScope).prop;
      return {
        name,
        title: typeof field.title === "string" ? field.title : name,
        ...(typeof field.description === "string" ? { description: field.description } : {}),
        required: required.has(name),
        centered: field.type === "boolean",
      };
    });
  return columns.length >= 2 ? columns : null;
}
