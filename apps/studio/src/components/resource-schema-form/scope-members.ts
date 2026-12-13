import type { JsonSchemaProperty } from "./types";

const SCOPE_KEY = "x-telo-scope";

/** The entry a scope holds: a resource declaration — its kind and name, with
 *  whatever else that kind takes written beside them. */
const MEMBER_SHAPE: JsonSchemaProperty = {
  type: "object",
  required: ["kind"],
  additionalProperties: true,
  properties: {
    kind: { type: "string", title: "Kind" },
    metadata: {
      type: "object",
      title: "Metadata",
      properties: { name: { type: "string", title: "Name" } },
      additionalProperties: true,
    },
  },
};

/**
 * A property annotated `x-telo-scope` that states no type of its own holds the
 * scope's members — declarations of resources that live only while it runs —
 * so it is drawn as the list of declarations it is, never as a text box.
 */
export function withScopeMembers(prop: JsonSchemaProperty): JsonSchemaProperty {
  if (!(SCOPE_KEY in prop)) return prop;
  if (prop.type !== undefined || prop.items !== undefined || prop.$ref !== undefined) return prop;
  if (prop.oneOf !== undefined || prop.anyOf !== undefined || prop.allOf !== undefined) return prop;
  return { ...prop, type: "array", items: MEMBER_SHAPE };
}
