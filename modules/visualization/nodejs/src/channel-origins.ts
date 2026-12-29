/**
 * What a channel's expression says about its values before a row is read: the property they come
 * from, with its title and number format, and whether they are numbers, dates or names.
 *
 * It is answered by the CEL checker's own list of where a result may come from, so a guard, a
 * reversed test or a `cel.bind` around `row.revenue` still reads as `row.revenue`, and anything
 * computed as nothing.
 */

import { CelEnvironment, parseExpression, walkTree, type CelNode, type ResultOrigin } from "@telorun/cel";
import type { NumberFormat } from "@telorun/i18n";
import type { RowsInput } from "./chart-input.js";

/** A day (`2026-03-14`) or an instant (`2026-03-14T09:00:00Z`), both texts on the wire. */
export type Temporal = "date" | "date-time";

export type ValueType = "number" | "time" | "category";

export interface ChannelOrigins {
  /** False where the channel says nothing of a format or a title: it reads no row, or answers only literals. */
  readonly claims: boolean;
  /** The one property every answer comes from. */
  readonly property: string | undefined;
  readonly title: string | undefined;
  /** The one format every answer has; plain where they differ or are computed. */
  readonly format: NumberFormat | undefined;
  readonly temporal: Temporal | undefined;
  /** Undefined where the expression's type says nothing, and the values decide. */
  readonly type: ValueType | undefined;
}

type SchemaObject = Record<string, unknown>;

const isObject = (value: unknown): value is SchemaObject => typeof value === "object" && value !== null && !Array.isArray(value);

function atPointer(document: unknown, pointer: string): SchemaObject | undefined {
  let node: unknown = document;
  for (const raw of pointer.split("/").slice(1)) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    node = Array.isArray(node) ? node[Number(key)] : isObject(node) && Object.hasOwn(node, key) ? node[key] : undefined;
  }
  return isObject(node) ? node : undefined;
}

/** The row's schema with each property that is a local reference written out, so a read of it names the property. */
function withOwnProperties(schema: object): SchemaObject {
  const { properties } = schema as SchemaObject;
  if (!isObject(properties)) return schema as SchemaObject;
  const own: SchemaObject = {};
  for (const [name, property] of Object.entries(properties)) {
    let at: unknown = property;
    for (let hops = 0; hops < 64 && isObject(at) && typeof at.$ref === "string" && at.$ref.startsWith("#/"); hops++) {
      const { $ref, ...beside } = at;
      at = { ...atPointer(schema, decodeURIComponent($ref.slice(1))), ...beside };
    }
    own[name] = at;
  }
  return { ...(schema as SchemaObject), properties: own };
}

function isLiteral(node: CelNode | undefined): boolean {
  if (node?.kind === "unary") return node.operator === "-" && isLiteral(node.operand);
  return node?.kind === "literal";
}

const PROPERTY = /^\/properties\/([^/]+)(?:\/(?:anyOf|oneOf)\/\d+)*$/;

const sameFormat = (a: NumberFormat | undefined, b: NumberFormat | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.unit === b.unit &&
    (a.decimals === undefined ? undefined : Number(a.decimals)) === (b.decimals === undefined ? undefined : Number(b.decimals)) &&
    (a.compact ?? false) === (b.compact ?? false) &&
    (a.suffix ?? "") === (b.suffix ?? ""));

/** The one format all of them are, or none where they differ. */
export function agreedFormat(formats: readonly (NumberFormat | undefined)[]): NumberFormat | undefined {
  return formats.every((format) => sameFormat(format, formats[0])) ? formats[0] : undefined;
}

const TYPES: Readonly<Record<string, ValueType>> = {
  int: "number",
  uint: "number",
  double: "number",
  string: "category",
  bool: "category",
  "google.protobuf.Timestamp": "time",
};

function typeNamed(names: readonly string[]): ValueType | undefined {
  const types = new Set(names.flatMap((name) => name.split("|")).filter((name) => name !== "null").map((name) => TYPES[name]));
  const [type] = types;
  return types.size === 1 ? type : undefined;
}

/** The checker over one entry's `row` and `previous`. Every other name is untyped. */
export class OriginReader {
  private readonly environment: CelEnvironment;
  private readonly schema: SchemaObject;

  constructor(
    base: CelEnvironment,
    private readonly input: RowsInput,
  ) {
    this.schema = withOwnProperties(input.row);
    this.environment = base
      .clone()
      .registerVariable("row", { schema: this.schema })
      .registerVariable("previous", { schema: { anyOf: [{ $ref: "#" }, { type: "null" }] }, document: this.schema });
  }

  read(expression: string): ChannelOrigins {
    // Diagnostics are the check's own business before the application runs; here only the origins are read.
    const { resultOrigins = [], typeName } = this.environment.check(expression, { schemaNodes: true });
    const nodes = new Map<string, CelNode>();
    // The outer of two nodes over one text is the one written; brackets are no node.
    for (const node of walkTree(parseExpression(expression).root)) {
      if (!nodes.has(String(node.range))) nodes.set(String(node.range), node);
    }
    const answers = resultOrigins.filter((origin) => !isLiteral(nodes.get(String(origin.range))));
    if (answers.length === 0) {
      return { claims: false, property: undefined, title: undefined, format: undefined, temporal: undefined, type: typeNamed([typeName]) };
    }
    const read = answers.map((origin) => this.propertyOf(origin));
    const [first] = read;
    const property = first !== undefined && read.every((each) => each?.name === first.name) ? first.name : undefined;
    const temporal = this.temporalOf(answers);
    const title = property === undefined ? undefined : atPointer(this.schema, `/properties/${property}`)?.title;
    return {
      claims: true,
      property,
      title: typeof title === "string" && title !== "" ? title : undefined,
      format: agreedFormat(read.map((each) => (each === undefined ? undefined : this.input.formats?.[each.plain]))),
      temporal,
      type: temporal === undefined ? typeNamed(answers.map((origin) => origin.typeName)) : "time",
    };
  }

  private propertyOf(origin: ResultOrigin): { name: string; plain: string } | undefined {
    if (origin.schemaNode?.document !== this.schema) return undefined;
    const name = PROPERTY.exec(origin.schemaNode.pointer)?.[1];
    return name === undefined ? undefined : { name, plain: name.replace(/~1/g, "/").replace(/~0/g, "~") };
  }

  private temporalOf(answers: readonly ResultOrigin[]): Temporal | undefined {
    const formats = answers.map(({ schemaNode, typeName }) => {
      if (typeName === "google.protobuf.Timestamp") return "date-time";
      return schemaNode === undefined ? undefined : atPointer(schemaNode.document, schemaNode.pointer)?.format;
    });
    if (!formats.every((format) => format === "date" || format === "date-time")) return undefined;
    return formats.every((format) => format === "date") ? "date" : "date-time";
  }
}
