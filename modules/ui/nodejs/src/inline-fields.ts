import { RuntimeError, type ResourceContext } from "@telorun/sdk";
import { inputSpec, relationSpec } from "./entered-fields.js";
import { isField, type FieldSpec } from "./field-answer.js";
import type { LayoutInputs } from "./listing-layout.js";
import { plainTypes, type JsonSchema } from "./model-schema.js";
import { fileCardinality } from "./file-property.js";
import { typeFits } from "./write-shape.js";

/** An inline field as written — a property name or a field kind — and where it is written. */
export interface InlineEntry {
  /** The entry's place under its layout, as a diagnostic names it: `fields[0]`, `columns[1].field`. */
  at: string;
  entry: unknown;
}

const properties = (schema: JsonSchema | undefined): Record<string, JsonSchema> => (schema?.properties ?? {}) as Record<string, JsonSchema>;

/**
 * The field specs of a layout's inline fields, in the order written — the one
 * function every layout kind and `Ui.FieldColumn` call, and the twin of the four
 * rules each states. An inline field writes through the collection's
 * `schemas.update`, so a field kind is called with that shape as its model.
 * Each entry must name a property the listing's model declares and the update
 * shape carries with a fitting type that is not a file, which a merge patch
 * cannot carry, and a field names no group, since a layout declares none.
 */
export async function inlineFields(entries: InlineEntry[], inputs: LayoutInputs, ctx: ResourceContext, owner: string): Promise<FieldSpec[]> {
  const update = inputs.collection.schemas.update;
  const model = properties(inputs.model);
  const written = properties(update);
  const specs: FieldSpec[] = [];
  for (const { at, entry } of entries) {
    const place = `${owner}: '${at}'`;
    const answer =
      typeof entry === "string"
        ? undefined
        : await ctx
            .resolveRef(entry, isField, () => `'${at}' of ${owner}`, "Ui.Field")
            .invoke({ model: update ?? { type: "object", properties: {} } });
    const property = answer?.property ?? (entry as string);
    if (!update) {
      throw new RuntimeError(
        "ERR_UI_WRITE_UNDECLARED",
        `${place} edits a property of a collection that declares no 'schemas.update', which an inline field writes through ('${property}'). Declare it under the collection's 'schemas', or remove this field.`,
      );
    }
    if (!Object.hasOwn(model, property)) {
      throw new RuntimeError(
        "ERR_UI_LAYOUT_PROPERTY_UNKNOWN",
        `${place} edits a property the listing's model does not declare ('${property}'). Use a property of the listing's 'model', or add this one to it.`,
      );
    }
    const target = Object.hasOwn(written, property) ? written[property] : undefined;
    const have = plainTypes(model[property]);
    const want = target ? plainTypes(target) : [];
    if (target !== undefined && fileCardinality(target) !== undefined) {
      throw new RuntimeError(
        "ERR_UI_WRITE_SHAPE_MISMATCH",
        `${place} edits '${property}', which the collection's 'schemas.update' declares as a file, and an inline write cannot carry one. Edit it in a form, or declare another type.`,
      );
    }
    if (target === undefined || (have.length > 0 && want.length > 0 && !typeFits(have, want))) {
      throw new RuntimeError(
        "ERR_UI_WRITE_SHAPE_MISMATCH",
        target === undefined
          ? `${place} edits '${property}', which the collection's 'schemas.update' does not declare. Use a property of that shape, or declare it there.`
          : `${place} edits '${property}' as ${have.join(" | ")}, which the collection's 'schemas.update' declares as ${want.join(" | ")}. Use the type that shape declares.`,
      );
    }
    let spec: FieldSpec;
    if (answer) {
      const problem = answer.problems[0];
      if (problem) throw new RuntimeError(`ERR_${problem.code}`, `${place} ${problem.message}`);
      if (!answer.spec) {
        throw new RuntimeError(
          "ERR_OUTPUT_INVALID",
          `${place} answered no field for '${property}', which the collection's 'schemas.update' declares, and named no problem. A field answers a spec whenever it can enter its property.`,
        );
      }
      spec = answer.spec;
    } else {
      spec = Object.hasOwn(inputs.relations, property) ? relationSpec(property, target, inputs.relations[property]) : inputSpec(property, target);
    }
    if (spec.group !== undefined) {
      throw new RuntimeError(
        "ERR_UI_FIELD_GROUP_UNKNOWN",
        `${place} names a group, and a layout declares none ('${spec.group as string}'). Remove 'group'.`,
      );
    }
    specs.push(spec);
  }
  return specs;
}
