import { plainSchemaOf } from "@telorun/sdk";
import type { Operator } from "./collection-endpoint.js";
import { plainTypes, unionBranches, type JsonSchema } from "./model-schema.js";

/** How a value is entered: `Ui.Control`, plus a filter bar's `none`. */
export type Control = "auto" | "select" | "options" | "toggle" | "slider" | "tags" | "none";

const SCALARS = ["string", "number", "integer", "boolean"];
const SINGLE = ["eq", "gt", "gte", "lt", "lte"];

const isNode = (value: unknown): value is JsonSchema => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Whether a control can enter a property — the twin of the `Ui.controlFits`
 * function, held to the same rows (`conformance/control-fits.json`).
 * `operator` is a filter's, or `null` for a form field, whose value is a list
 * when the property is an `array` and is entered by its `items` then. A field's
 * property holds one plain value or a list of them, whatever its control.
 * `absent` holds whether the property is missing, entered with a toggle. A union
 * (`anyOf`, no `type`) fits when exactly one of its branches does. The property
 * is read in its plain JSON form first, so a value type fits as the JSON it is written in.
 */
export function controlFits(control: Control, property: JsonSchema, operator: Operator | null): boolean {
  if (operator === "absent") return control === "auto" || control === "toggle" || control === "none";
  return unionBranches(plainSchemaOf(property)).filter((branch) => branchFits(control, branch, operator)).length === 1;
}

/** The formats whose grammar admits the empty text. */
const BLANK_FORMATS = new Set(["json-pointer", "uri-reference", "iri-reference", "uri-template", "regex"]);

/** Whether the empty text can be entered in a form field's property — the twin of the `Ui.takesBlank` function. */
export function takesBlank(property: JsonSchema): boolean {
  const plain = plainSchemaOf(property);
  const branches = unionBranches(plain).filter((branch) => controlFits("auto", branch, null));
  if (branches.length !== 1 || plainTypes(branches[0]).join() !== "string") return false;
  return [plain, branches[0]].every(
    (node) =>
      node.enum === undefined &&
      !(node.minLength > 0) &&
      (node.pattern === undefined || new RegExp(node.pattern, "u").test("")) &&
      (node.format === undefined || BLANK_FORMATS.has(node.format)),
  );
}

function branchFits(control: Control, property: JsonSchema, operator: Operator | null): boolean {
  const listed = operator === null && plainTypes(property).join() === "array";
  const element = !listed ? property : isNode(property.items) ? property.items : {};
  const types = plainTypes(element);
  const plain = types.length === 0 ? Array.isArray(element.enum) : types.every((type) => SCALARS.includes(type));
  if (operator === null && !plain) return false;
  switch (control) {
    case "auto":
      return plain;
    case "select":
    case "options":
      return Array.isArray(element.enum) || types.join() === "boolean";
    case "toggle":
      return types.join() === "boolean" && (operator === null ? !listed : operator === "eq");
    case "slider":
      return (
        types.length > 0 &&
        types.every((type) => type === "number" || type === "integer") &&
        element.minimum !== undefined &&
        element.maximum !== undefined &&
        (operator === null ? !listed : SINGLE.includes(operator))
      );
    case "tags":
      return operator === null ? listed : operator === "in";
    case "none":
      return operator !== null;
  }
}
