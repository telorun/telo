import type { ResourceContext, ResourceInstance, TextRecord } from "@telorun/sdk";
import { enteredFields, type GroupConfig } from "./entered-fields.js";
import { baseSpec, type FieldAnswer, type FieldProblem, type FieldResource } from "./field-answer.js";
import { closeSchema, declaredModel, labelOf, modelSchema, propertyPresentation, type JsonSchema } from "./model-schema.js";
import { fixedValues, variantRefusal } from "./record-fit.js";

/** One shape of a union field as written. A member holding nothing is one left out. */
interface VariantConfig {
  model: unknown;
  label?: TextRecord | null;
  fields?: unknown[] | null;
  groups?: GroupConfig[] | null;
}

type UnionFieldResource = FieldResource & {
  discriminator: string;
  variants: Record<string, VariantConfig>;
};

/** The one value `schema` fixes `member` to, by `const` or a one-value `enum`; `undefined` where it fixes none. */
function fixedValue(schema: JsonSchema, member: string): unknown {
  const declared = (schema.properties as Record<string, JsonSchema> | undefined)?.[member];
  return declared === undefined ? undefined : fixedValues(declared)[0];
}

function discriminatorProblem(discriminator: string, key: string, fixed: unknown): FieldProblem {
  const found = typeof fixed === "string" ? `whose '${discriminator}' is '${fixed}', not '${key}'` : `that does not fix '${discriminator}' to '${key}'`;
  return {
    code: "UI_UNION_VARIANT_MISMATCH",
    message: `'variants.${key}' has a model ${found}. Name the variant by the value its model fixes`,
  };
}

function modelProblem(refusal: "noObject" | "noShape", property: string, discriminator: string, key: string): FieldProblem {
  return {
    code: "UI_FIELD_MODEL_MISMATCH",
    message:
      refusal === "noObject"
        ? `enters '${property}', which holds no object. Give the property the shapes of the variants, or use a field for its type`
        : `'variants.${key}' has a model '${property}' does not admit: no shape the property allows has its members, their types and its '${discriminator}'. Add the shape to the property, or remove the variant`,
  };
}

/** `schema` without the member the chooser writes, which no field of a variant enters. */
function without(schema: JsonSchema, member: string): JsonSchema {
  const { [member]: _chosen, ...properties } = (schema.properties ?? {}) as Record<string, JsonSchema>;
  return {
    ...schema,
    properties,
    ...(Array.isArray(schema.required) ? { required: schema.required.filter((name: string) => name !== member) } : {}),
  };
}

export async function create(resource: UnionFieldResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const owner = `Ui.UnionField '${resource.metadata.name}'`;
  const { discriminator } = resource;
  return {
    async invoke({ model }: { model: JsonSchema }): Promise<FieldAnswer> {
      const properties = (model?.properties ?? {}) as Record<string, JsonSchema>;
      if (!Object.hasOwn(properties, resource.property)) return { property: resource.property, problems: [] };
      const property = closeSchema(properties[resource.property], model, ctx);
      const variants = [];
      for (const [key, variant] of Object.entries(resource.variants)) {
        const slot = `variants.${key}.model`;
        const schema = modelSchema(variant.model, ctx, owner, slot);
        const fixed = fixedValue(schema, discriminator);
        if (fixed !== key) return { property: resource.property, problems: [discriminatorProblem(discriminator, key, fixed)] };
        const refusal = variantRefusal(property, schema, discriminator);
        if (refusal) return { property: resource.property, problems: [modelProblem(refusal, resource.property, discriminator, key)] };
        const { fields, groups } = await enteredFields(
          without(schema, discriminator),
          without(declaredModel(variant.model, ctx, owner, slot), discriminator),
          variant.fields,
          variant.groups,
          ctx,
          `${owner} (variants.${key})`,
          "model",
        );
        variants.push({ value: key, label: variant.label ?? labelOf(key, schema), model: schema, fields, groups });
      }
      return {
        property: resource.property,
        problems: [],
        spec: {
          ...baseSpec("union", resource, properties[resource.property]),
          discriminator,
          variants,
          present: propertyPresentation(model, resource.property, { ctx, owner }),
        },
      };
    },
  };
}
