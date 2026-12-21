import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import { enteredFields, type GroupConfig } from "./entered-fields.js";
import { baseSpec, type FieldAnswer, type FieldProblem, type FieldResource } from "./field-answer.js";
import { isMap } from "./field-controllers.js";
import { closeSchema, declaredModel, fragmentSchema, modelSchema, plainTypes, propertyPresentation, type JsonSchema } from "./model-schema.js";
import { modelMismatch } from "./object-field-controller.js";

type RepeaterFieldResource = FieldResource & {
  model: unknown;
  fields?: unknown[] | null;
  groups?: GroupConfig[] | null;
};

const isNode = (value: unknown): value is JsonSchema => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether a schema is the shape of one record. */
const isRecordShape = (schema: JsonSchema): boolean => (plainTypes(schema).length === 0 ? isNode(schema.properties) : plainTypes(schema).join() === "object");

/** `node` of the closed schema `root`, each local reference — a `$defs` entry, or `#` for the
 *  root, which a shape leading back to itself is closed with — followed to what it names.
 *  `undefined` for a reference naming nothing, or one leading only back to itself. */
function followed(node: JsonSchema, root: JsonSchema): JsonSchema | undefined {
  const seen = new Set<string>();
  let at: unknown = node;
  while (isNode(at) && typeof at.$ref === "string") {
    const reference = at.$ref;
    if (seen.has(reference)) return undefined;
    seen.add(reference);
    at = reference === "#" ? root : reference.startsWith("#/$defs/") ? (root.$defs as Record<string, unknown> | undefined)?.[reference.slice("#/$defs/".length)] : undefined;
  }
  return isNode(at) ? at : undefined;
}

/** A row of the closed `property`, as a schema that needs nothing else to be read; `undefined`
 *  when it is not the shape of a record. */
function recordRow(node: unknown, property: JsonSchema): JsonSchema | undefined {
  const row = isNode(node) ? followed(node, property) : undefined;
  return row && isRecordShape(row) ? fragmentSchema(row, property) : undefined;
}

/** What a property repeats: a list of records, or a map of them keyed by text — each read through
 *  the local reference a shape repeating itself is closed with. `undefined` for any other property. */
export function repeatedRows(property: JsonSchema): { keyed: boolean; row: JsonSchema } | undefined {
  if (plainTypes(property).join() === "array") {
    const row = recordRow(property.items, property);
    return row && { keyed: false, row };
  }
  if (!isMap(property)) return undefined;
  const row = recordRow(property.additionalProperties, property);
  return row && { keyed: true, row };
}

const propertyProblem = (name: string): FieldProblem => ({
  code: "UI_REPEATER_PROPERTY_INVALID",
  message: `enters a property that is neither a list of records nor a map of them ('${name}'): an array whose 'items' are an object, or an object with no 'properties' whose 'additionalProperties' are one.`,
});

const mismatchProblem = (name: string): FieldProblem => ({
  code: "UI_FIELD_MODEL_MISMATCH",
  message: `enters a property whose records its 'model' does not fit ('${name}'): each record must be an object, and 'model' must declare a type for each member the record types alike, require every member the record requires and add none a closed record refuses. Give the records the shape of 'model', or 'model' a shape the records admit.`,
});

export async function create(resource: RepeaterFieldResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const owner = `Ui.RepeaterField '${resource.metadata.name}'`;
  return {
    async invoke({ model }: { model: JsonSchema }): Promise<FieldAnswer> {
      const properties = (model?.properties ?? {}) as Record<string, JsonSchema>;
      if (!Object.hasOwn(properties, resource.property)) return { property: resource.property, problems: [] };
      // The property as the plain, self-contained schema a renderer holds the form to.
      const property = closeSchema(properties[resource.property], model, ctx);
      const rows = repeatedRows(property);
      if (rows === undefined) return { property: resource.property, problems: [propertyProblem(resource.property)] };
      const schema = modelSchema(resource.model, ctx, owner);
      if (modelMismatch(rows.row, schema)) return { property: resource.property, problems: [mismatchProblem(resource.property)] };
      const { fields, groups } = await enteredFields(
        schema,
        declaredModel(resource.model, ctx, owner),
        resource.fields,
        resource.groups,
        ctx,
        owner,
        "model",
      );
      return {
        property: resource.property,
        problems: [],
        spec: { ...baseSpec("repeater", resource, property), keyed: rows.keyed, model: schema, fields, groups, present: propertyPresentation(model, resource.property, { ctx, owner }) },
      };
    },
  };
}
