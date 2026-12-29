import type { Path } from "./document-places.js";

/** What `GET /kinds` answers: what the user may build a dashboard from. */
export interface Palette {
  readonly kinds: readonly PaletteKind[];
  readonly datasets: readonly PaletteDataset[];
  readonly composites: readonly { readonly key: string }[];
  readonly marks: readonly { readonly key: string; readonly props: FieldSchema }[];
  readonly charts: readonly { readonly key: string; readonly props: FieldSchema }[];
  readonly shapes: readonly { readonly key: string }[];
}

export interface PaletteKind {
  readonly kind: string;
  /** What it is called, in the reader's language. */
  readonly title: string;
  readonly extends: readonly string[];
  readonly description?: string;
  readonly schema: FieldSchema;
}

/** Something a dataset has: the name a document asks for it by, and what it is called. */
export interface PaletteField {
  readonly name: string;
  readonly title: string;
}

export interface PaletteDimension extends PaletteField {
  readonly type: "text" | "integer" | "number" | "boolean" | "date" | "instant";
}

export interface PaletteDataset {
  readonly key: string;
  readonly dimensions: readonly PaletteDimension[];
  readonly measures: readonly PaletteField[];
}

/** Whether a dimension is a time, which a grain groups and a period filters. */
export const isTime = ({ type }: PaletteDimension): boolean => type === "date" || type === "instant";

/** A name offered to choose, and the words it is offered in. */
export type Named = readonly [name: string, words: string];

/** What the fields of a dataset are called, the name beside a title two of them share. */
export function fieldWords({ dimensions, measures }: PaletteDataset): ReadonlyMap<string, string> {
  const fields = [...dimensions, ...measures];
  return new Map(fields.map(({ name, title }) => [name, fields.some((other) => other.name !== name && other.title === title) ? `${title} (${name})` : title]));
}

/** What a slot takes: a kind, or any of several, and whatever extends one. */
export type SlotKinds = string | readonly string[];

/** A JSON Schema as a form reads it, with the annotations that say what a field takes. */
export interface FieldSchema {
  readonly $ref?: string;
  readonly $defs?: Readonly<Record<string, FieldSchema>>;
  readonly title?: string;
  readonly description?: string;
  readonly type?: string | readonly string[];
  readonly enum?: readonly unknown[];
  /** The values of a list, each with what it is called. */
  readonly oneOf?: readonly TitledValue[];
  readonly anyOf?: readonly FieldSchema[];
  readonly properties?: Readonly<Record<string, FieldSchema>>;
  readonly additionalProperties?: boolean | FieldSchema;
  readonly items?: FieldSchema;
  readonly required?: readonly string[];
  readonly default?: unknown;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly maxItems?: number;
  readonly "x-telo-ref"?: { readonly kind: SlotKinds };
  readonly "x-telo-eval"?: string | { readonly mode: string };
  readonly "x-telo-known-values"?: { readonly keysOf?: string };
}

export interface TitledValue {
  readonly const: unknown;
  readonly title: string;
}

export const kindNamed = (palette: Palette, kind: unknown): PaletteKind | undefined => palette.kinds.find((each) => each.kind === kind);

/** Whether a field of a declaration still stands in its form: a kind it is changed to may have none of that name. */
export function hasField(palette: Palette, at: (path: Path) => unknown, path: Path): boolean {
  for (let depth = path.length - 1; depth >= 0; depth -= 1) {
    const holder = at(path.slice(0, depth)) as { kind?: unknown } | null | undefined;
    const known = kindNamed(palette, holder?.kind);
    if (known) return Object.hasOwn(known.schema.properties ?? {}, path[depth]!);
  }
  return true;
}

/** What a kind is called, one the palette lacks by its name. */
export const kindWords = (palette: Palette, kind: string): string => kindNamed(palette, kind)?.title ?? kind;

/** The kinds that may stand where a slot takes `slot`. */
export const kindsFor = (palette: Palette, slot: SlotKinds): readonly PaletteKind[] => palette.kinds.filter(({ kind, extends: parents }) => [slot].flat().some((each) => each === kind || parents.includes(each)));

/** Where a document names an entry of the catalog, by what the slot takes. */
const CATALOG_SLOTS: Readonly<Record<string, "datasets" | "composites" | "marks" | "charts" | "shapes">> = {
  "SemanticLayer.Dataset": "datasets",
  "Ui.Composite": "composites",
  "Visualization.MarkExport": "marks",
  "Visualization.ChartExport": "charts",
  "Visualization.GeographicShapes": "shapes",
};

/** The section of the catalog whose keys a slot takes; undefined for one a declaration is written in. */
export const catalogSection = (slot: SlotKinds): (typeof CATALOG_SLOTS)[string] | undefined => {
  const [kind, ...others] = [slot].flat();
  return kind !== undefined && others.length === 0 ? CATALOG_SLOTS[kind] : undefined;
};

/** A schema with what it refers to read in its place, its own words first. */
export function resolvedSchema(schema: FieldSchema, root: FieldSchema): FieldSchema {
  if (schema.$ref === undefined) return schema;
  const name = decodeURIComponent(schema.$ref.replace("#/$defs/", "")).replaceAll("~1", "/").replaceAll("~0", "~");
  const target = root.$defs?.[name];
  if (!target) return schema;
  const { $ref: _ref, ...own } = schema;
  const read = resolvedSchema(target, root);
  const properties = own.properties && read.properties && Object.fromEntries(Object.entries(read.properties).map(([key, member]) => [key, { ...resolvedSchema(member, root), ...own.properties![key], ...(own.properties![key]?.items && { items: { ...resolvedSchema(member, root).items, ...own.properties![key]!.items } }) }]));
  return { ...read, ...own, ...(properties && { properties }) };
}

/** What a field is edited with. */
export type FieldShape =
  | { readonly as: "channel" }
  | { readonly as: "text" }
  | { readonly as: "kind"; readonly slot: SlotKinds }
  | { readonly as: "choice"; readonly options: readonly TitledValue[] }
  | { readonly as: "names"; readonly of: NameSource; readonly many: boolean }
  | { readonly as: "flag" }
  | { readonly as: "number"; readonly whole: boolean }
  | { readonly as: "words" }
  | { readonly as: "list"; readonly item: FieldSchema }
  | { readonly as: "fields"; readonly properties: Readonly<Record<string, FieldSchema>> }
  | { readonly as: "entries"; readonly item: FieldSchema; readonly of?: NameSource }
  | { readonly as: "cells" }
  | { readonly as: "source" };

/** Where the names a field may hold come from. */
export type NameSource = "datasets" | "composites" | "marks" | "charts" | "shapes" | "dimensions" | "timeDimensions" | "measures" | "selected" | "parameters" | "periods";

/** The fields that name something of the dashboard or its dataset, which their schema leaves a plain text: by the last keys of their place. */
const NAMED: readonly (readonly [RegExp, NameSource])[] = [
  [/\/query\/dimensions$/, "dimensions"],
  [/\/query\/measures$/, "measures"],
  [/\/query\/grains$/, "timeDimensions"],
  [/\/query\/comparison\/dimension$/, "timeDimensions"],
  [/\/query\/sort\/\d+\/property$/, "selected"],
  [/\/dimension$/, "dimensions"],
  [/\/unfilteredBy$/, "parameters"],
  [/\/(?:controls|selections)\/\d+\/(?:parameter|from|to)$/, "parameters"],
  [/\/filters\/\d+\/parameter$/, "parameters"],
  [/\/controls\/\d+\/default$/, "periods"],
];

const isText = (schema: FieldSchema, root: FieldSchema): boolean =>
  schema.anyOf?.some((each) => each.$ref?.includes("Message") || each.$ref?.includes("BoundText") || (each.anyOf !== undefined && isText(each, root))) ?? schema.$ref?.includes("Message") ?? false;

/** What a field takes, from its schema and its place in the document. */
export function fieldShape(written: FieldSchema, root: FieldSchema, pointer: string): FieldShape {
  const schema = resolvedSchema(written, root);
  const named = NAMED.find(([place]) => place.test(pointer))?.[1];
  const catalog = schema["x-telo-ref"] && catalogSection(schema["x-telo-ref"].kind);
  if (catalog) return { as: "names", of: catalog, many: false };
  if (schema["x-telo-ref"]) return { as: "kind", slot: schema["x-telo-ref"].kind };
  if (typeof schema["x-telo-eval"] === "object") return { as: "channel" };
  if (named && schema.type === "array") return { as: "names", of: named, many: true };
  if (named && schema.type === "string") return { as: "names", of: named, many: false };
  if (isText(schema, root)) return { as: "text" };
  if (schema.oneOf) return { as: "choice", options: schema.oneOf };
  if (schema.enum) return { as: "choice", options: schema.enum.map((value) => ({ const: value, title: String(value) })) };
  if (schema.type === "boolean") return { as: "flag" };
  if (schema.type === "integer" || schema.type === "number") return { as: "number", whole: schema.type === "integer" };
  if (schema.type === "string") return { as: "words" };
  if (schema.type === "array" && schema.items) {
    return schema.items.$ref?.includes("Dashboards.Cell") ? { as: "cells" } : { as: "list", item: schema.items };
  }
  if (schema.type === "object" && schema.properties) return { as: "fields", properties: schema.properties };
  if (schema.type === "object" && typeof schema.additionalProperties === "object") return { as: "entries", item: schema.additionalProperties, ...(named && { of: named }) };
  return { as: "source" };
}
