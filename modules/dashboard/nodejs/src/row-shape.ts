import type { DatasetQuestion, DatasetSettings } from "@telorun/semantic-layer";

export type JsonSchema = Readonly<Record<string, unknown>>;

/** How the rows of one question are typed and written. */
export interface RowShape {
  /** The JSON Schema of one row. */
  readonly row: JsonSchema;
  /** The number format of each measure that has one. */
  readonly formats: Readonly<Record<string, unknown>>;
}

/** An object holding exactly `names`, each as `typed` says. */
export const closedObject = (names: readonly string[], typed: Readonly<Record<string, unknown>> = {}): JsonSchema => ({
  type: "object",
  required: names,
  additionalProperties: false,
  properties: Object.fromEntries(names.map((name) => [name, typed[name] ?? {}])),
});

export const propertiesOf = (model: JsonSchema | undefined) => model?.properties as Readonly<Record<string, JsonSchema>> | undefined;

/** The shape of what a dataset answers to a question, which is known before it is asked. */
export function rowShape(question: Pick<DatasetQuestion, "dimensions" | "measures">, settings: DatasetSettings, model: JsonSchema | undefined): RowShape {
  const dimensions = question.dimensions ?? [];
  const measures = question.measures ?? [];
  const formats = measures.flatMap((name) => (settings.measures[name]?.format ? [[name, settings.measures[name].format] as const] : []));
  return { row: closedObject([...new Set([...dimensions, ...measures])], propertiesOf(model)), formats: Object.fromEntries(formats) };
}
