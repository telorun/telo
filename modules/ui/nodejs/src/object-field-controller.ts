import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import { enteredFields, type GroupConfig } from "./entered-fields.js";
import { baseSpec, type FieldAnswer, type FieldProblem, type FieldResource } from "./field-answer.js";
import { declaredModel, modelSchema, plainTypes, propertyPresentation, type JsonSchema } from "./model-schema.js";

type ObjectFieldResource = FieldResource & {
  model: unknown;
  fields?: unknown[] | null;
  groups?: GroupConfig[] | null;
};

const isRecord = (value: unknown): value is Record<string, JsonSchema> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether `model` definitely fails to fit `property`: the property is not an
 *  object, a member's types differ, a required member is not required by the
 *  model, or the model adds a member a closed property refuses. */
export function modelMismatch(property: JsonSchema, model: JsonSchema): boolean {
  const types = plainTypes(property);
  if (types.length > 0 && !(types.length === 1 && types[0] === "object")) return true;
  const required = (model.required ?? []) as string[];
  if (((property.required ?? []) as string[]).some((name) => !required.includes(name))) return true;
  const held = isRecord(property.properties) ? property.properties : {};
  const own = isRecord(model.properties) ? model.properties : {};
  if (property.additionalProperties === false && Object.keys(own).some((name) => !Object.hasOwn(held, name))) return true;
  return Object.entries(own).some(([name, member]) => {
    if (!Object.hasOwn(held, name) || !isRecord(member) || !isRecord(held[name])) return false;
    const have = plainTypes(member);
    const want = plainTypes(held[name]);
    return have.length > 0 && want.length > 0 && !have.every((type) => want.includes(type) || (type === "integer" && want.includes("number")));
  });
}

const mismatchProblem = (name: string): FieldProblem => ({
  code: "UI_FIELD_MODEL_MISMATCH",
  message: `enters a property its 'model' does not fit ('${name}'): the property must be an object, and 'model' must declare a type for each member the property types alike, require every member the property requires and add none a closed property refuses. Give the property the shape of 'model', or 'model' a shape the property admits.`,
});

export async function create(resource: ObjectFieldResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const owner = `Ui.ObjectField '${resource.metadata.name}'`;
  return {
    async invoke({ model }: { model: JsonSchema }): Promise<FieldAnswer> {
      const properties = (model?.properties ?? {}) as Record<string, JsonSchema>;
      if (!Object.hasOwn(properties, resource.property)) return { property: resource.property, problems: [] };
      const property = properties[resource.property];
      const schema = modelSchema(resource.model, ctx, owner);
      if (modelMismatch(property, schema)) return { property: resource.property, problems: [mismatchProblem(resource.property)] };
      const { fields, groups } = await enteredFields(
        schema,
        declaredModel(resource.model, ctx, owner),
        resource.fields,
        resource.groups,
        ctx,
        owner,
        "model",
      );
      return { property: resource.property, problems: [], spec: { ...baseSpec("object", resource, property), model: schema, fields, groups, present: propertyPresentation(model, resource.property, { ctx, owner }) } };
    },
  };
}
