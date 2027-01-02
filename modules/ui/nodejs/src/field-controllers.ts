import { RuntimeError, type ResourceContext } from "@telorun/sdk";
import { addressSpec, type AddressConfig } from "./address-spec.js";
import { controlFits, takesBlank, type Control } from "./control-fit.js";
import {
  baseSpec,
  blankProblem,
  choiceControlProblem,
  choiceFits,
  controlProblem,
  fieldController,
  optionValueMismatch,
  optionValueProblem,
  type FieldProblem,
  type FieldResource,
} from "./field-answer.js";
import { labelOf, plainTypes, propertyPresentation, type JsonSchema } from "./model-schema.js";
import { descriptionOf } from "./spec-texts.js";
import { isOptionSource, type OptionSourceSpec } from "./option-source.js";
import { dialogSpec, isSurface } from "./surface-spec.js";
import { fileCardinality, heldKind } from "./file-property.js";
import { dateRangeEntryProblems, dateRangeEntrySpec, type DateRangeEntryConfig } from "./date-range-presets.js";

const options = (value: unknown, resource: FieldResource, ctx: ResourceContext): Promise<OptionSourceSpec> =>
  ctx
    .resolveRef(value, isOptionSource, () => `'options' of Ui field '${resource.metadata.name}'`, "Ui.OptionSource")
    .provide();

type InputResource = FieldResource & { control?: Control | null; allowBlank?: boolean | null; autocomplete?: string | null };

export const InputFieldController = fieldController<InputResource>(async (resource, property) => {
  const control = resource.control ?? "auto";
  const allowBlank = resource.allowBlank === true;
  const problems = controlFits(control, property, null) ? [] : [controlProblem(control, resource.property)];
  if (allowBlank && (control !== "auto" || !takesBlank(property))) problems.push(blankProblem(resource.property));
  const autofill = resource.autocomplete != null ? { autocomplete: resource.autocomplete } : {};
  return { problems, spec: { ...baseSpec("input", resource, property), control, allowBlank, ...autofill } };
});

export const ChoiceFieldController = fieldController<FieldResource & { options: unknown; control?: Control | null }>(
  async (resource, property, ctx) => {
    const control = resource.control ?? "auto";
    const source = await options(resource.options, resource, ctx);
    const problems: FieldProblem[] = [];
    if (!choiceFits(control, property)) problems.push(choiceControlProblem(control, resource.property));
    if (optionValueMismatch(property, source)) problems.push(optionValueProblem(resource.property));
    return { problems, spec: { ...baseSpec("choice", resource, property), control, options: source } };
  },
);

export const PickerFieldController = fieldController<FieldResource & { options: unknown; surface?: unknown }>(
  async (resource, property, ctx) => {
    const source = await options(resource.options, resource, ctx);
    const surface =
      resource.surface == null
        ? dialogSpec()
        : await ctx
            .resolveRef(resource.surface, isSurface, () => `'surface' of Ui.PickerField '${resource.metadata.name}'`, "Ui.Overlay")
            .provide();
    const problems = optionValueMismatch(property, source) ? [optionValueProblem(resource.property)] : [];
    return { problems, spec: { ...baseSpec("picker", resource, property), options: source, surface } };
  },
);

type FileResource = FieldResource & { display?: "button" | "dropzone" | null; mediaTypes?: string[] | null; maxBytes?: number | bigint | null };

export const FileFieldController = fieldController<FileResource>(async (resource, property) => {
  const cardinality = fileCardinality(property);
  const problems: FieldProblem[] =
    cardinality === undefined
      ? [
          {
            code: "UI_FILE_PROPERTY_INVALID",
            message: `enters '${resource.property}', which is ${heldKind(property)}; a file field enters a byte stream ('x-telo-type: { name: Telo.Stream, of: Telo.Bytes }') or a list of them. Give the property that type, or enter it with another field kind.`,
          },
        ]
      : [];
  return {
    problems,
    spec: {
      ...baseSpec("file", resource, property),
      display: resource.display ?? "button",
      multiple: cardinality === "many",
      mediaTypes: resource.mediaTypes ?? null,
      maxBytes: resource.maxBytes == null ? null : Number(resource.maxBytes),
    },
  };
});

type DateRangeResource = FieldResource & DateRangeEntryConfig & { timeZone?: string | null };

/** What a property that is one object of exactly `from` and `to` holds of each, a day or an instant; undefined for any other. */
function rangeFormat(property: JsonSchema): "date" | "date-time" | undefined {
  const members = property.properties;
  if (property.type !== "object" || members === null || typeof members !== "object") return undefined;
  const names = Object.keys(members);
  if (names.length !== 2) return undefined;
  return (["date", "date-time"] as const).find((format) =>
    ["from", "to"].every((name) => names.includes(name) && members[name]?.type === "string" && members[name]?.format === format),
  );
}

export const DateRangeFieldController = fieldController<DateRangeResource>(async (resource, property, ctx) => {
  const name = resource.property;
  const problems: FieldProblem[] = [];
  const format = rangeFormat(property);
  if (!format) {
    problems.push({
      code: "UI_DATE_RANGE_PROPERTY_INVALID",
      message: `enters a property that is not a date range ('${name}'): an object of exactly 'from' and 'to', each 'type: string', both with 'format: date' or both with 'format: date-time'.`,
    });
  }
  const entry = await dateRangeEntrySpec(resource, ctx, `Ui.DateRangeField '${resource.metadata.name}'`);
  if (entry.default !== null && property.default !== undefined) {
    problems.push({
      code: "UI_DATE_RANGE_DEFAULT_CONFLICT",
      message: `starts at a preset while the model gives the property a 'default' too ('${name}'). Remove the field's 'default', or the property's.`,
    });
  }
  problems.push(...dateRangeEntryProblems(entry, format));
  return { problems, spec: { ...baseSpec("dateRange", resource, property), ...entry, ...(resource.timeZone == null ? {} : { timeZone: resource.timeZone }) } };
});

/** Whether a property is a map: an object with no members of its own and a schema for the rest. */
export function isMap(property: JsonSchema): boolean {
  const members = property.properties;
  return (
    plainTypes(property).join() === "object" &&
    (members === undefined || (members !== null && typeof members === "object" && Object.keys(members).length === 0)) &&
    property.additionalProperties !== null &&
    typeof property.additionalProperties === "object" &&
    !Array.isArray(property.additionalProperties)
  );
}

export const KeyValueFieldController = fieldController<FieldResource & { control?: Control | null }>(async (resource, property, ctx, model) => {
  const control = resource.control ?? "auto";
  const name = resource.property;
  if (!isMap(property)) {
    return {
      problems: [
        {
          code: "UI_KEY_VALUE_PROPERTY_INVALID",
          message: `enters a property that is not a map ('${name}'): an object with no 'properties' and an 'additionalProperties' schema.`,
        },
      ],
      spec: { type: "keyValue", property: name, label: labelOf(name, property) },
    };
  }
  const problems = controlFits(control, property.additionalProperties, null)
    ? []
    : [{ ...controlProblem(control, name), message: `asks for a control the map's values cannot be entered with ('${control}' for '${name}'). Every control needs one plain value or a list of them; 'select' and 'options' need an 'enum' or a boolean, 'toggle' a boolean, 'slider' a number declaring 'minimum' and 'maximum', and 'tags' a list.` }];
  return {
    problems,
    spec: {
      type: "keyValue",
      property: name,
      label: labelOf(name, property),
      description: descriptionOf(property),
      control,
      present: propertyPresentation(model, name, { ctx, owner: `Ui.KeyValueField '${resource.metadata.name}'` }),
      ...(resource.group != null ? { group: resource.group } : {}),
      ...(resource.visible != null ? { visible: resource.visible } : {}),
    },
  };
});

type ParsedTextResource = FieldResource & { valueModel: unknown; parse: AddressConfig; format: AddressConfig };

/** The canonical identity (`telo:<Module>/<Shape>`) of the shape a schema node or a `use: schema` slot names, if it names one. */
function shapeIdentity(node: unknown): string | undefined {
  const ref = (node as { $ref?: unknown } | null)?.$ref;
  return typeof ref === "string" && ref.startsWith("telo:") && !ref.startsWith("telo://") ? ref : undefined;
}

export const ParsedTextFieldController = fieldController<ParsedTextResource>(async (resource, property, ctx) => {
  const owner = `Ui.ParsedTextField '${resource.metadata.name}'`;
  const wanted = shapeIdentity(resource.valueModel);
  if (wanted === undefined) {
    throw new RuntimeError("ERR_REF_UNRESOLVED", `${owner}: 'valueModel' does not name a data shape. Point it at a Telo.JsonSchema.`);
  }
  const held = shapeIdentity(property);
  const problems: FieldProblem[] =
    held === wanted
      ? []
      : [
          {
            code: "UI_FIELD_VALUE_MODEL_MISMATCH",
            message: `enters a property that is not the shape its 'valueModel' names ('${resource.property}' holds ${held === undefined ? "no named shape" : `'${held}'`}, not '${wanted}'). Make the property reference that shape, or name the property's shape as 'valueModel'.`,
          },
        ];
  return {
    problems,
    spec: {
      type: "parsedText",
      property: resource.property,
      label: labelOf(resource.property, property),
      description: descriptionOf(property),
      parse: addressSpec(resource.parse, ctx, `${owner} parse`),
      format: addressSpec(resource.format, ctx, `${owner} format`),
      ...(resource.group != null ? { group: resource.group } : {}),
      ...(resource.visible != null ? { visible: resource.visible } : {}),
    },
  };
});
