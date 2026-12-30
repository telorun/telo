import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import { enteredFields, type GroupConfig } from "./entered-fields.js";
import { baseSpec, type FieldAnswer, type FieldProblem, type FieldResource } from "./field-answer.js";
import { closeSchema, declaredModel, modelSchema, plainTypes, propertyPresentation, type JsonSchema } from "./model-schema.js";
import { recordFits } from "./record-fit.js";

type ObjectFieldResource = FieldResource & {
  model: unknown;
  fields?: unknown[] | null;
  groups?: GroupConfig[] | null;
};

/** Whether the closed `property` holds objects the closed `model` is a shape of. */
function holdsModel(property: JsonSchema, model: JsonSchema): boolean {
  const types = plainTypes(property);
  return (types.length === 0 || types.join() === "object") && recordFits(property, model);
}

const mismatchProblem = (name: string): FieldProblem => ({
  code: "UI_FIELD_MODEL_MISMATCH",
  message: `enters a property its 'model' does not fit ('${name}'): the property must be an object, and 'model' must declare a type for each member the property types alike, fix none to a value the property excludes, require every member the property requires and add none a closed property refuses. Give the property the shape of 'model', or 'model' a shape the property admits.`,
});

export async function create(resource: ObjectFieldResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const owner = `Ui.ObjectField '${resource.metadata.name}'`;
  return {
    async invoke({ model }: { model: JsonSchema }): Promise<FieldAnswer> {
      const properties = (model?.properties ?? {}) as Record<string, JsonSchema>;
      if (!Object.hasOwn(properties, resource.property)) return { property: resource.property, problems: [] };
      const property = properties[resource.property];
      const schema = modelSchema(resource.model, ctx, owner);
      if (!holdsModel(closeSchema(property, model, ctx), schema)) return { property: resource.property, problems: [mismatchProblem(resource.property)] };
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
