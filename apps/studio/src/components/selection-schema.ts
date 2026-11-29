import { selectUnionBranch } from "@telorun/analyzer";
import { parsePointer, readPointer } from "../lib/json-pointer";
import { isRecord } from "../lib/utils";
import type { ModuleSchemas, Selection } from "../model";
import { inlineResourceKind } from "./resource-schema-form/ref-candidates";
import { resolveField } from "./resource-schema-form/schema-scope";
import type { JsonSchemaProperty } from "./resource-schema-form/types";

type Fields = Record<string, unknown>;

/** The fields of the resource a pointer is inside: the innermost one declared
 *  inline on the way there, else the resource itself. */
export function resourceFieldsAt(fields: Fields, pointer: string): Fields {
  let resource = fields;
  let node: unknown = fields;
  for (const segment of parsePointer(pointer)) {
    if (Array.isArray(node)) node = node[segment as number];
    else if (isRecord(node)) node = node[segment as string];
    else break;
    if (isRecord(node) && inlineResourceKind(node)) resource = node;
  }
  return resource;
}

/**
 * The object schema a selection's form is drawn from, and the document its
 * references resolve against: the selected node with the references it IS
 * followed, and a union read as the branch `values` is written against. One
 * that cannot be followed is handed on as it stands, for the form to say so.
 */
export function selectionSchema(
  selection: Pick<Selection, "pointer" | "schema" | "document">,
  fields: Fields,
  values: Fields,
  schemas: ModuleSchemas | undefined,
): { schema: Fields; document: Fields } {
  const linked = selection.document ? selection.schema : (schemas?.link(selection.schema) ?? selection.schema);
  const holder = readPointer(fields, selection.pointer.replace(/\/[^/]*$/, ""));
  const { prop, root } = resolveField(linked as JsonSchemaProperty, {
    root: selection.document ?? linked,
    schemas,
    resource: resourceFieldsAt(fields, selection.pointer),
    holder: isRecord(holder) ? holder : undefined,
  });
  const document = root ?? linked;
  const schema = prop.properties ? prop : selectUnionBranch(prop, values, document);
  return { schema, document };
}
