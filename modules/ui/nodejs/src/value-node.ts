import { RuntimeError, type TextRecord } from "@telorun/sdk";
import type { RootSchemas } from "./element.js";
import { columnHeader, modelShape, presentation, schemaAt, shapeLabels, type Shape, type ShapeReader } from "./model-schema.js";
import { chainOf, type Binding, type Chain } from "./row-binding.js";

/** What a value read from a root comes with: what the root's schema says of it. */
export interface DescribedValue {
  /** How it is shown, where the schema says. */
  present?: Record<string, unknown>;
  labels: ReturnType<typeof shapeLabels>;
  /** What the model calls it, blank where it names no place of a root. */
  title: TextRecord;
}

/** The shape the place a chain names is declared as, where its root says. */
export function shapeAt(chain: Chain | undefined, roots: RootSchemas, reader: ShapeReader, where: string): Shape | undefined {
  const root = chain && roots[chain.root];
  return root && schemaAt(modelShape(root, reader, chain.root), chain.path, reader, where);
}

/** What the roots in scope say of the value a binding names. */
export function describedValue(value: Binding, roots: RootSchemas, reader: ShapeReader, where: string): DescribedValue {
  const chain = chainOf(value);
  const target = shapeAt(chain, roots, reader, where);
  const present = presentation(target, reader, where);
  return { ...(present ? { present } : {}), labels: shapeLabels(target), title: columnHeader(undefined, chain, target) };
}

const DATE_FORMATS: readonly unknown[] = ["date", "date-time"];

/** Whether a declared `type` is a string, possibly nullable, and nothing else. */
function declaresString(type: unknown): boolean {
  if (type === "string") return true;
  if (!Array.isArray(type)) return false;
  const types = type.filter((each) => each !== "null");
  return types.length === 1 && types[0] === "string";
}

/**
 * What the roots say of a date or a date-time, refusing a declared string with
 * no date format: the runtime twin of the type `telo check` gives the field,
 * for a tree it did not judge.
 */
export function describedTime(value: Binding, roots: RootSchemas, reader: ShapeReader, where: string): DescribedValue {
  const described = describedValue(value, roots, reader, where);
  const { present } = described;
  if (present && declaresString(present.type) && !DATE_FORMATS.includes(present.format)) {
    const chain = chainOf(value);
    const written = chain ? [chain.root, ...chain.path].join(".") : "the value";
    const declared = present.format === undefined ? "with no format" : `of format ${String(present.format)}`;
    throw new RuntimeError(
      "ERR_UI_TIME_VALUE_NOT_DATE",
      `${where}: '${written}' is a string ${declared}; a time takes a string of format date or date-time. Declare that format on what it reads, or draw it with a 'Ui.Value'.`,
    );
  }
  return described;
}
