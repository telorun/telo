/**
 * A schema as the PLAIN JSON form of the value it declares — what a delegated
 * site's bindings are typed by, since the evaluator outside the kernel reads
 * plain JSON. The form itself is the SDK's one definition (`plainSchemaNode`);
 * this wrapper adds the analyzer's provenance: a node is rebuilt only where
 * something beneath it changes, carries the place it was written at (a rebuilt
 * keyword map too), and is answered by identity every time it is asked.
 *
 * Browser-safe: no Node built-ins.
 */
import { literalSpellingRefusal, type CelType } from "@telorun/cel";
import { plainSchemaNode, readValueTypeSlot, valueTypeOf, valueTypePlaceholder } from "@telorun/sdk";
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
  const open: { readonly node: Schema; readonly beneath: Schema[] }[] = [];
  const enter = (node: Schema): void => {
    // A node met again beneath itself is left as written.
    memo.set(node, node);
    const beneath: Schema[] = [];
    plainSchemaNode(node, (sub) => {
      if (isSchema(sub)) beneath.push(sub);
      return sub;
    });
    open.push({ node, beneath: beneath.reverse() });
  };
  enter(schema);
  for (let at = open.at(-1); at; at = open.at(-1)) {
    const next = at.beneath.pop();
    if (next) {
      if (!memo.has(next)) enter(next);
      continue;
    }
    open.pop();
    const { node } = at;
    const plain = plainSchemaNode(node, (sub) => (isSchema(sub) ? memo.get(sub) : sub));
    if (plain !== node) {
      inheritSchemaPlace(plain, node);
      if (isDeclaredDocument(node)) declaredDocument(plain);
      for (const [key, value] of Object.entries(plain)) {
        if (isSchema(value) && isSchema(node[key])) inheritSchemaPlace(value, node[key]);
      }
    }
    memo.set(node, plain);
    memo.set(plain, plain);
  }
  return memo.get(schema)!;
}

/** What {@link unspelledValueType} answers for a reference slot, when asked about one. */
export const UNSPELLED_REFERENCE = "reference";

/**
 * The value type a schema holds, at any depth, whose value no CEL literal
 * spells — so a value of the schema cannot be written into an expression — or
 * undefined. `shapeOf` answers the node a reference leaving the document names.
 * With `references`, a reference slot is one too: what it holds is an instance,
 * answered {@link UNSPELLED_REFERENCE}.
 */
export function unspelledValueType(
  schema: unknown,
  shapeOf: (ref: string) => unknown,
  options: { readonly references?: boolean } = {},
  seen: Set<object> = new Set(),
): string | undefined {
  // The next to read is the last.
  const pending: unknown[] = [schema];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!isSchema(node) || seen.has(node)) continue;
    seen.add(node);
    if (options.references && node["x-telo-ref"] !== undefined) return UNSPELLED_REFERENCE;
    const entry = valueTypeOf(node);
    if (entry) {
      const standIn = valueTypePlaceholder(node);
      const spelled = !entry.live && (standIn === undefined || literalSpellingRefusal(standIn) === undefined);
      if (spelled) continue;
      return readValueTypeSlot(node)?.name ?? entry.name;
    }
    const beneath: unknown[] = typeof node.$ref === "string" && !node.$ref.startsWith("#") ? [shapeOf(node.$ref)] : [];
    for (const [key, value] of Object.entries(node)) {
      if (DATA.has(key) || key.startsWith("x-")) continue;
      beneath.push(...(SCHEMA_MAPS.has(key) && isSchema(value) ? Object.values(value) : Array.isArray(value) ? value : [value]));
    }
    pending.push(...beneath.reverse());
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
