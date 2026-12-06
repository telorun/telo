import { modelRequestRejected, type ResponseFormat } from "@telorun/ai";

/** Constraints the endpoint's structured output cannot enforce. Dropping them
 *  keeps the request accepted; the consumer validates the answer against the
 *  full schema, so nothing is lost. `minItems` of 0 or 1 is supported and kept. */
const UNSUPPORTED = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "minContains",
  "maxContains",
];

const SCHEMA_MAPS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"];
const SCHEMA_VALUES = ["items", "additionalProperties", "not", "if", "then", "else", "contains", "propertyNames"];
const SCHEMA_LISTS = ["anyOf", "allOf", "oneOf", "prefixItems"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObjectSchema(node: Record<string, unknown>): boolean {
  const type = node.type;
  return type === "object" || (Array.isArray(type) && type.includes("object")) || isRecord(node.properties);
}

/** The subset of a JSON Schema the endpoint accepts: every object closed, the
 *  constraints it cannot enforce removed. Input is never mutated. An object whose
 *  `additionalProperties` is a schema (a map), or that is open with no declared
 *  `properties`, is refused: closing it would make the model return it empty, and
 *  leaving it open is not accepted. */
export function projectSchema(node: unknown, path = ""): unknown {
  if (!isRecord(node)) return node;
  const out: Record<string, unknown> = { ...node };
  for (const key of UNSUPPORTED) delete out[key];
  if (typeof out.minItems === "number" && out.minItems > 1) delete out.minItems;
  for (const key of SCHEMA_MAPS) {
    const map = out[key];
    if (isRecord(map)) {
      out[key] = Object.fromEntries(
        Object.entries(map).map(([name, sub]) => [name, projectSchema(sub, `${path}/${key}/${name}`)]),
      );
    }
  }
  for (const key of SCHEMA_VALUES) {
    if (isRecord(out[key])) out[key] = projectSchema(out[key], `${path}/${key}`);
  }
  for (const key of SCHEMA_LISTS) {
    if (Array.isArray(out[key])) {
      out[key] = (out[key] as unknown[]).map((sub, index) => projectSchema(sub, `${path}/${key}/${index}`));
    }
  }
  if (isObjectSchema(out)) {
    if (isRecord(node.additionalProperties)) {
      throw modelRequestRejected(
        `Anthropic: the response schema at '${path || "/"}' types its additional properties, a map, which the ` +
          `endpoint's structured output cannot enforce: the model would return it empty. Declare the members ` +
          `as named properties, or as a list of { key, value } records.`,
      );
    }
    if (!isRecord(node.properties) && node.additionalProperties !== false) {
      throw modelRequestRejected(
        `Anthropic: the response schema at '${path || "/"}' is an open object with no declared properties. The ` +
          `endpoint requires closed objects with declared properties, and closing this one would make the model ` +
          `return it empty. Declare its properties.`,
      );
    }
    out.additionalProperties = false;
  }
  return out;
}

/** The request's `output_config.format` for a contract `responseFormat`. */
export function outputFormat(format: ResponseFormat): Record<string, unknown> {
  return { type: "json_schema", schema: projectSchema(format.schema) };
}
