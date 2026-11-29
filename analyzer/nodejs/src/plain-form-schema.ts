/**
 * A schema as the PLAIN JSON form of the value it declares — what a delegated
 * site's bindings are typed by, since the evaluator outside the kernel reads
 * plain JSON: a value type's instance is the text its encoding writes (a
 * `Telo.Timestamp` an RFC 3339 string), and a nominal type over a JSON value is
 * that value. A type with no plain form (a live one) is left as written.
 *
 * A node is rebuilt only where something beneath it changes, carries the place
 * it was written at, and is answered by identity every time it is asked.
 *
 * Browser-safe: no Node built-ins.
 */
import { literalSpellingRefusal, type CelType } from "@telorun/cel";
import { plainEncodingOf, readValueTypeSlot, valueTypeOf, valueTypePlaceholder, X_TELO_TYPE } from "@telorun/sdk";
import { declaredDocument, isDeclaredDocument } from "./referenced-shape.js";
import { inheritSchemaPlace } from "./schema-provenance.js";

type Schema = Record<string, any>;

const isSchema = (value: unknown): value is Schema => !!value && typeof value === "object" && !Array.isArray(value);

/** Keywords whose value is a map of schemas, a list of schemas, or data. */
const SCHEMA_MAPS: ReadonlySet<string> = new Set(["properties", "patternProperties", "$defs", "definitions"]);
const DATA: ReadonlySet<string> = new Set(["default", "const", "enum", "examples", "required"]);

const memo = new WeakMap<object, Schema>();

export function plainFormSchema(schema: Schema): Schema {
  const known = memo.get(schema);
  if (known) return known;
  // A node met again beneath itself is left as written.
  memo.set(schema, schema);
  const plain = plainNode(schema);
  if (plain !== schema) {
    inheritSchemaPlace(plain, schema);
    if (isDeclaredDocument(schema)) declaredDocument(plain);
  }
  memo.set(schema, plain);
  memo.set(plain, plain);
  return plain;
}

function plainNode(schema: Schema): Schema {
  const entry = valueTypeOf(schema);
  if (entry && !entry.live) {
    const { [X_TELO_TYPE]: _type, ...rest } = schema;
    const encoding = plainEncodingOf(schema);
    return { ...rest, ...(encoding ? (encoding.schema as Schema) : rest.type === undefined ? { type: entry.base } : {}) };
  }
  let out: Schema | undefined;
  const put = (key: string, value: unknown) => ((out ??= { ...schema })[key] = value);
  for (const [key, value] of Object.entries(schema)) {
    if (DATA.has(key) || key.startsWith("x-")) continue;
    if (SCHEMA_MAPS.has(key) && isSchema(value)) {
      let map: Schema | undefined;
      for (const [name, child] of Object.entries(value)) {
        const plain = isSchema(child) ? plainFormSchema(child) : child;
        if (plain !== child) (map ??= inheritSchemaPlace({ ...value }, value))[name] = plain;
      }
      if (map) put(key, map);
    } else if (Array.isArray(value)) {
      const items = value.map((child) => (isSchema(child) ? plainFormSchema(child) : child));
      if (items.some((item, i) => item !== value[i])) put(key, items);
    } else if (isSchema(value)) {
      const plain = plainFormSchema(value);
      if (plain !== value) put(key, plain);
    }
  }
  return out ?? schema;
}

/**
 * The value type a schema holds, at any depth, whose value no CEL literal
 * spells — so a value of the schema cannot be written into an expression — or
 * undefined. `shapeOf` answers the node a reference leaving the document names.
 */
export function unspelledValueType(
  schema: unknown,
  shapeOf: (ref: string) => unknown,
  seen: Set<object> = new Set(),
): string | undefined {
  if (!isSchema(schema) || seen.has(schema)) return undefined;
  seen.add(schema);
  const entry = valueTypeOf(schema);
  if (entry) {
    const standIn = valueTypePlaceholder(schema);
    const spelled = !entry.live && (standIn === undefined || literalSpellingRefusal(standIn) === undefined);
    return spelled ? undefined : (readValueTypeSlot(schema)?.name ?? entry.name);
  }
  if (typeof schema.$ref === "string" && !schema.$ref.startsWith("#")) {
    const found = unspelledValueType(shapeOf(schema.$ref), shapeOf, seen);
    if (found) return found;
  }
  for (const [key, value] of Object.entries(schema)) {
    if (DATA.has(key) || key.startsWith("x-")) continue;
    const children = SCHEMA_MAPS.has(key) && isSchema(value) ? Object.values(value) : Array.isArray(value) ? value : [value];
    for (const child of children) {
      const found = unspelledValueType(child, shapeOf, seen);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * The plain JSON form of a checked CEL type as a schema: what a value leaving
 * the evaluator is, where no schema node says. Undefined for a type nothing is
 * known of.
 */
export function schemaOfPlainType(type: CelType): Schema | undefined {
  switch (type.kind) {
    case "primitive":
      switch (type.name) {
        case "int":
        case "uint":
          return { type: "integer" };
        case "double":
          return { type: "number" };
        case "bool":
          return { type: "boolean" };
        case "null":
          return { type: "null" };
        case "timestamp":
          return { type: "string", format: "date-time" };
        case "string":
        case "bytes":
        case "duration":
          return { type: "string" };
        default:
          return undefined;
      }
    case "list": {
      const items = schemaOfPlainType(type.element);
      return { type: "array", ...(items ? { items } : {}) };
    }
    case "map": {
      const value = schemaOfPlainType(type.value);
      return { type: "object", additionalProperties: value ?? true };
    }
    case "record": {
      const properties: Schema = {};
      for (const [name, field] of type.fields) properties[name] = schemaOfPlainType(field) ?? {};
      const open = type.additionalFields !== undefined || type.patternParts !== undefined;
      return { type: "object", properties, additionalProperties: open };
    }
    case "union": {
      const members = type.members.map(schemaOfPlainType);
      return members.every((member) => member !== undefined) ? { anyOf: members } : undefined;
    }
    case "nominal":
      return schemaOfPlainType(type.base);
    default:
      return undefined;
  }
}
