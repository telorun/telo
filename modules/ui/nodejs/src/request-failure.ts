import { canonicalTypeSchemaId } from "@telorun/sdk";
import type { SpecNode } from "./composite.js";
import type { RootSchemas } from "./element.js";
import type { JsonSchema, ShapeReader } from "./model-schema.js";
import { mintedChain } from "./row-binding.js";
import { describedValue } from "./value-node.js";

/** The schema of `error`, what a failed request is read as. */
export const REQUEST_ERROR: JsonSchema = { $ref: canonicalTypeSchemaId("Ui", "RequestError") };

/** A `value` node `ui` draws itself, of the member of a root. */
export function memberNode(root: string, member: string, roots: RootSchemas, reader: ShapeReader, style?: string): SpecNode {
  const value = mintedChain(root, [member]);
  const { title, ...described } = describedValue(value, roots, reader, `${root}.${member}`);
  return { type: "value", value, ...described, ...(style === undefined ? {} : { style }), fill: false };
}

/** What a `failure` tree is when the author leaves it out: the error's code and message. */
export function failureNode(roots: RootSchemas, reader: ShapeReader): SpecNode {
  return {
    type: "stack",
    style: "danger",
    children: [memberNode("error", "code", roots, reader, "strong"), memberNode("error", "message", roots, reader)],
    press: null,
    fill: false,
  };
}

/** A node tree that resolved to nothing still occupies its place. */
export const NOTHING: SpecNode = { type: "stack", children: [], press: null, fill: false };
