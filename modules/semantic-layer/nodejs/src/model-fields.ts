import { InvokeError, RuntimeError, type ResourceContext } from "@telorun/sdk";
import type { DatasetField, FieldType } from "./dataset-contract.js";

type JsonSchema = Record<string, any>;

// The same reading as `modelSchema` in modules/crud/nodejs/src/model-schema.ts; keep the two alike.
/** The JSON Schema `model` names: a derived shape, a live one, one the registry holds, or one written in place. */
export function modelSchema(model: unknown, ctx: ResourceContext, owner: string): JsonSchema {
  const derived = ctx.resolveSynthesizedSchema?.("/model");
  if (derived) return derived;
  if (model && typeof model === "object") {
    const value = model as JsonSchema;
    if (value.schema && typeof value.schema === "object") return value.schema;
    const key = typeof value.$ref === "string" ? value.$ref : value.name;
    if (typeof key === "string") {
      const found = ctx.lookupSchema(key);
      if (found) return found;
    } else if (value.type || value.properties) {
      return value;
    }
  }
  throw new RuntimeError("ERR_REF_UNRESOLVED", `${owner}: 'model' does not name a data shape.`);
}

const BY_JSON_TYPE: Record<string, FieldType> = { string: "text", integer: "integer", number: "number", boolean: "boolean" };

/** What a property of the model holds, null apart; undefined where it says nothing a field can hold. */
function fieldOf(property: JsonSchema, ctx: ResourceContext): DatasetField | undefined {
  if (typeof property.$ref === "string") {
    const named = ctx.lookupSchema(property.$ref) as JsonSchema | undefined;
    return named && fieldOf(named, ctx);
  }
  const valueType = typeof property["x-telo-type"] === "string" ? property["x-telo-type"] : property["x-telo-type"]?.name;
  if (valueType === "Telo.Timestamp") return { type: "instant", timestamp: true };
  if (property.format === "date-time") return { type: "instant" };
  if (property.format === "date") return { type: "date" };
  const types = [property.type ?? []].flat().filter((type: string) => type !== "null");
  if (types.length === 1 && Object.hasOwn(BY_JSON_TYPE, types[0])) return { type: BY_JSON_TYPE[types[0]] };
  if (types.length === 2 && types.includes("integer") && types.includes("number")) return { type: "number" };
  for (const branch of (property.anyOf ?? property.oneOf ?? []) as JsonSchema[]) {
    const field = branch.type === "null" ? undefined : fieldOf(branch, ctx);
    if (field) return field;
  }
  const listed = new Set((property.enum ?? []).filter((value: unknown) => value !== null).map((value: unknown) => typeof value));
  if (listed.size === 1) {
    const [only] = listed;
    if (only === "string") return { type: "text" };
    if (only === "boolean") return { type: "boolean" };
    if (only === "number") return { type: property.enum.every(Number.isInteger) ? "integer" : "number" };
  }
  return undefined;
}

export function modelField(schema: JsonSchema, name: string, ctx: ResourceContext, owner: string): DatasetField {
  const property = Object.hasOwn(schema.properties ?? {}, name) ? (schema.properties[name] as JsonSchema) : undefined;
  const field = property && fieldOf(property, ctx);
  if (field) return field;
  if (!property) throw new InvokeError("ERR_SEMANTIC_LAYER_FIELD_UNKNOWN", `${owner}: 'model' has no property '${name}'.`);
  throw new InvokeError(
    "ERR_SEMANTIC_LAYER_FIELD_TYPE_UNSUPPORTED",
    `${owner}: gives '${name}' a type in 'model' that no dataset can hold. Use text, a number, a boolean, a date or a time.`,
  );
}

export const isTime = (field: DatasetField | undefined): boolean => field?.type === "date" || field?.type === "instant";
