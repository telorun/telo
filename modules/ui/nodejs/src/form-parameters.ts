import { RuntimeError } from "@telorun/sdk";
import { controlFits } from "./control-fit.js";
import type { FieldSpec } from "./field-answer.js";
import { isNeverKept } from "./file-property.js";
import { plainTypes, type JsonSchema } from "./model-schema.js";

/** Where a form writes its values on the page's address: a query parameter by property, or one per member of an object property. */
export type FormParameters = Readonly<Record<string, string | Readonly<Record<string, string>>>>;

const isNode = (value: unknown): value is JsonSchema => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether one query parameter can hold a value of `property`: a plain value or a list of them, never one kept out of an address. */
const addressable = (property: JsonSchema): boolean => controlFits("auto", property, null) && !isNeverKept(property);

const unsupported = (at: string, held: string) =>
  new RuntimeError(
    "ERR_UI_FORM_PARAMETER_UNSUPPORTED",
    `${at} writes ${held}, which an address cannot hold. One parameter holds a string, a number, a boolean, one of an 'enum', or a list of those, never a password or a 'writeOnly' property; an object is written member by member, each a plain value.`,
  );

const unknown = (at: string, what: string) =>
  new RuntimeError("ERR_UI_FORM_PARAMETER_UNKNOWN_PROPERTY", `${at} writes ${what}. Use a property of 'model', or add this one to it.`);

const notEntered = (at: string, what: string) =>
  new RuntimeError(
    "ERR_UI_FORM_PARAMETER_NOT_ENTERED",
    `${at} writes ${what}, which no field enters, so what the address says of it would never be read. List a field for it, or remove it from 'parameters'.`,
  );

/** The parameters as a renderer receives them, held to the model they write and the fields entering it; null for a form writing none. */
export function formParameters(written: FormParameters | null | undefined, schema: JsonSchema, fields: readonly FieldSpec[], owner: string): FormParameters | null {
  if (written == null) return null;
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const takenBy = new Map<string, string>();
  for (const [property, target] of Object.entries(written)) {
    const at = `${owner}: 'parameters.${property}'`;
    if (!Object.hasOwn(properties, property)) throw unknown(at, "a property the model does not declare");
    const declared = properties[property]!;
    if (typeof target === "string") {
      if (!addressable(declared)) throw unsupported(at, `'${property}'`);
    } else {
      if (!isNode(declared.properties)) throw unsupported(at, `the members of '${property}', which is no object of plain values`);
      const members = declared.properties as Record<string, JsonSchema>;
      for (const member of Object.keys(target)) {
        if (!Object.hasOwn(members, member)) throw unknown(at, `the member '${member}', which its property does not declare`);
        if (!addressable(members[member]!) || plainTypes(members[member]!).join() === "array") throw unsupported(at, `the member '${member}'`);
      }
    }
    const field = fields.find((each) => each.property === property);
    if (!field) throw notEntered(at, `'${property}'`);
    if (typeof target !== "string") {
      const nested = field.type === "object" ? (field.fields as FieldSpec[]) : undefined;
      const unentered = nested && Object.keys(target).find((member) => !nested.some((each) => each.property === member));
      if (unentered !== undefined) throw notEntered(at, `the member '${unentered}'`);
      const missing = field.type === "dateRange" ? ["from", "to"].find((end) => !Object.hasOwn(target, end)) : undefined;
      if (missing !== undefined) {
        throw new RuntimeError(
          "ERR_UI_FORM_PARAMETER_RANGE_HALF",
          `${at} writes one end of a period and not '${missing}', so a link would open another period than the one chosen. Give both 'from' and 'to' a parameter.`,
        );
      }
    }
    for (const parameter of typeof target === "string" ? [target] : Object.values(target)) {
      const other = takenBy.get(parameter);
      if (other !== undefined) {
        throw new RuntimeError(
          "ERR_UI_FORM_PARAMETER_DUPLICATE",
          `${at} writes the parameter '${parameter}', which '${other}' is written to too, so an address could hold only one of the two. Give each a parameter of its own.`,
        );
      }
      takenBy.set(parameter, property);
    }
  }
  return written;
}
