import { plainSchemaNode, plainSchemaOf, RuntimeError, type ResourceContext, type TextRecord } from "@telorun/sdk";
import { labelsOf, schemaText, textContextOf, type ValueLabel } from "./spec-texts.js";

export type JsonSchema = Record<string, any>;

const SCALARS = new Set(["string", "number", "integer", "boolean"]);

// The same reading as `modelSchema` in modules/crud/nodejs/src/model-schema.ts; keep the two alike.
/** The JSON Schema a `model:` slot names — a live shape, an inline declaration,
 *  a reference the registry holds, or a schema written in place. */
export function modelSchema(model: unknown, ctx: ResourceContext, owner: string, slot = "model", own = true): JsonSchema {
  const declared = declaredModel(model, ctx, owner, slot, own);
  return closeSchema(declared, declared, ctx);
}

/** The JSON Schema a `model:` slot names as declared — the shape a derived
 *  declaration there stands for first — each reference in it
 *  kept, naming its shape by canonical identity (`telo:<Module>/<Shape>`). */
export function declaredModel(model: unknown, ctx: ResourceContext, owner: string, slot = "model", own = true): JsonSchema {
  // `own: false` reads another resource's slot, which this context's declaration does not hold.
  const derived = own ? ctx.resolveSynthesizedSchema?.(`/${slot.split(".").join("/")}`) : undefined;
  if (derived) return derived as JsonSchema;
  if (model && typeof model === "object") {
    const value = model as Record<string, any>;
    if (value.schema && typeof value.schema === "object") return value.schema;
    const key = typeof value.$ref === "string" ? value.$ref : value.name;
    if (typeof key === "string") {
      const found = ctx.lookupSchema(key);
      if (found) return found as JsonSchema;
    } else if (value.type || value.properties) {
      return value;
    }
  }
  throw new RuntimeError("ERR_REF_UNRESOLVED", `${owner}: '${slot}' does not name a data shape.`);
}

/** The model's properties in declaration order. */
export function propertiesOf(schema: JsonSchema): [string, JsonSchema][] {
  return Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>);
}

/** A property's declared types, `null` aside. */
export function plainTypes(property: JsonSchema): string[] {
  const declared = property.type === undefined ? [] : [property.type].flat();
  return declared.filter((type: string) => type !== "null");
}

/** Holds one plain value: a string, a number, a boolean, or one of a listed set. */
export function isScalar(property: JsonSchema): boolean {
  const types = plainTypes(property);
  if (types.length === 0) return Array.isArray(property.enum);
  return types.every((type) => SCALARS.has(type));
}

/** What a form control can enter: one plain value, or a list of them. The one
 *  definition every form's default field set and field check read. */
export function isEnterable(property: JsonSchema): boolean {
  return unionBranches(plainSchemaOf(property)).filter(isEnterableBranch).length === 1;
}

/** The nodes a fit is judged over: a union's branches (`anyOf` with no `type`), else the property itself. */
export function unionBranches(property: JsonSchema): JsonSchema[] {
  if (property.type !== undefined || !Array.isArray(property.anyOf)) return [property];
  return property.anyOf.filter((branch: unknown): branch is JsonSchema => branch !== null && typeof branch === "object" && !Array.isArray(branch));
}

function isEnterableBranch(property: JsonSchema): boolean {
  if (isScalar(property)) return true;
  const types = plainTypes(property);
  const items = property.items;
  return types.length === 1 && types[0] === "array" && items !== null && typeof items === "object" && !Array.isArray(items) && isScalar(items);
}

/** A schema node read as the shape it names: the keywords written beside a
 *  reference first, then the shape it names, each with the document its own
 *  local pointers resolve in. */
export type Shape = { schema: JsonSchema; root: JsonSchema }[];

/** Who is reading, for a reference that cannot be followed. */
export interface ShapeReader {
  ctx: ResourceContext;
  owner: string;
}

function isNode(value: unknown): value is JsonSchema {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function atPointer(root: JsonSchema, pointer: string): unknown {
  let current: unknown = root;
  for (const token of pointer.split("/").slice(1)) {
    if (current === null || typeof current !== "object") return undefined;
    let decoded: string;
    try {
      decoded = decodeURIComponent(token);
    } catch (error) {
      // A token that is no URI text names nothing.
      if (error instanceof URIError) return undefined;
      throw error;
    }
    const key = decoded.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** Follows every `$ref` `node` holds — a registered shape, a pointer into its
 *  own document — to the shape it names. */
function shapeOf(node: unknown, root: JsonSchema, reader: ShapeReader, at: string): Shape {
  const shape: Shape = [];
  const open: { root: JsonSchema; key: string }[] = [];
  let current = node;
  let document = root;
  while (isNode(current)) {
    const key: unknown = current.$ref;
    if (typeof key !== "string") {
      shape.push({ schema: current, root: document });
      break;
    }
    if (open.some((entry) => entry.key === key && (!key.startsWith("#") || entry.root === document))) {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `${reader.owner}: '${at}' holds a reference ('${key}') that leads back to itself, so it names no data shape. Point it at a shape that does not lead back here.`,
      );
    }
    open.push({ root: document, key });
    const { $ref: followed, ...beside } = current;
    shape.push({ schema: beside, root: document });
    const hash = key.indexOf("#");
    const name = hash < 0 ? key : key.slice(0, hash);
    const named = name === "" ? document : reader.ctx.lookupSchema(name);
    const target = isNode(named) ? atPointer(named, hash < 0 ? "" : key.slice(hash + 1)) : undefined;
    if (!isNode(target) && typeof target !== "boolean") {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `${reader.owner}: '${at}' holds a reference ('${key}') that does not name a data shape. Declare that shape, or correct the reference.`,
      );
    }
    current = target;
    document = named as JsonSchema;
  }
  return shape;
}

/** A keyword of the shape, with the document its value's pointers resolve in. */
function keywordOf(shape: Shape, keyword: string): { value: unknown; root: JsonSchema } | undefined {
  for (const { schema, root } of shape) if (schema[keyword] !== undefined) return { value: schema[keyword], root };
  return undefined;
}

/** The shape a model slot's schema is. `at` names the slot. */
export function modelShape(schema: JsonSchema, reader: ShapeReader, at: string): Shape {
  return shapeOf(schema, schema, reader, at);
}

/** The shape a path of member names reaches, or `undefined` past its end.
 *  `at` names where `from` sits, for a reference that cannot be followed. */
export function schemaAt(from: Shape, path: string[], reader: ShapeReader, at: string): Shape | undefined {
  let current = from;
  let where = at;
  for (const key of path) {
    const properties = keywordOf(current, "properties");
    if (!properties || !isNode(properties.value) || !Object.hasOwn(properties.value, key)) return undefined;
    where = `${where}.${key}`;
    current = shapeOf(properties.value[key], properties.root, reader, where);
  }
  return current;
}

/** Whether a schema declares `member` among its properties, itself, through what it references or in any branch of its `allOf`. */
export function declaresMember(schema: JsonSchema, member: string, reader: ShapeReader, at: string): boolean {
  const seen = new Set<object>();
  const declares = (node: unknown, document: JsonSchema): boolean =>
    shapeOf(node, document, reader, at).some(({ schema: layer, root }) => {
      if (isNode(layer.properties) && Object.hasOwn(layer.properties, member)) return true;
      if (!Array.isArray(layer.allOf) || seen.has(layer.allOf)) return false;
      seen.add(layer.allOf);
      return layer.allOf.some((branch: unknown) => declares(branch, root));
    });
  return declares(schema, schema);
}

/** The shape of a list's elements, or `undefined` where it declares none. */
export function itemsOf(list: Shape, reader: ShapeReader, at: string): Shape | undefined {
  const items = keywordOf(list, "items");
  return items && isNode(items.value) ? shapeOf(items.value, items.root, reader, `${at}.items`) : undefined;
}

const DOCUMENT = "Document";

/** `node` as a schema of its own: the document its local references lead into
 *  travels with it under `$defs`, the references led there. A shape named by its
 *  canonical identity stays named. */
function standalone(node: JsonSchema, document: JsonSchema): JsonSchema {
  if (localReferences(node).size === 0) return node;
  const led = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(led);
    if (!isNode(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([keyword, member]) => [
        keyword,
        keyword === "$ref" && typeof member === "string" && member.startsWith("#") ? `#/$defs/${DOCUMENT}${member.slice(1)}` : DATA_KEYWORDS.has(keyword) ? member : led(member),
      ]),
    );
  };
  const { $id, $schema, ...held } = document;
  return { ...(led(node) as JsonSchema), $defs: { [DOCUMENT]: led(held) } };
}

/** The schema of a list's elements on its own ({@link standalone}), or `undefined` where it declares none. */
export function standaloneItems(list: Shape): JsonSchema | undefined {
  const items = keywordOf(list, "items");
  return items && isNode(items.value) ? standalone(items.value, items.root) : undefined;
}

/** What a shape says about a value, which decides how it is shown, as the wire's `Presentation`: a
 *  scalar's `type` and `format`; an object's declared members, in order, and what its other
 *  members are; a list's items. A shape already being presented higher up the path is not
 *  expanded again, so below it a value is presented as the kind it is at run time. */
export function presentation(target: Shape | undefined, reader: ShapeReader, at: string): JsonSchema | undefined {
  return target ? presentationOf(target, reader, at, new Set()) : undefined;
}

function presentationOf(target: Shape, reader: ShapeReader, at: string, path: Set<object>): JsonSchema | undefined {
  const named = target[target.length - 1].schema;
  if (path.has(named)) return undefined;
  const types = plainTypes({ type: keywordOf(target, "type")?.value });
  const properties = keywordOf(target, "properties");
  const additional = keywordOf(target, "additionalProperties");
  const items = keywordOf(target, "items");
  const members = properties && isNode(properties.value) ? properties : undefined;
  const object = members !== undefined || (types.includes("object") && !types.includes("array"));
  const list = !object && (types.includes("array") || (items !== undefined && isNode(items.value)));
  if (!object && !list) {
    const scalar: JsonSchema = {};
    for (const key of ["type", "format"]) {
      const found = keywordOf(target, key);
      if (found) scalar[key] = found.value;
    }
    return Object.keys(scalar).length > 0 ? scalar : undefined;
  }
  path.add(named);
  const part = (node: unknown, root: JsonSchema, where: string) => {
    const shape = shapeOf(node, root, reader, where);
    const present = presentationOf(shape, reader, where, path);
    return { shape, part: { labels: shapeLabels(shape), ...(present ? { present } : {}) } };
  };
  let present: JsonSchema;
  if (object) {
    present = {
      type: "object",
      members: Object.entries((members?.value ?? {}) as Record<string, unknown>).map(([name, node]) => {
        const { shape, part: shown } = part(node, members!.root, `${at}.${name}`);
        return { property: name, title: headerOf(name, shape), ...shown };
      }),
      additionalProperties: additional && isNode(additional.value) ? part(additional.value, additional.root, `${at}.*`).part : null,
    };
  } else {
    present = { type: "array", items: items && isNode(items.value) ? part(items.value, items.root, `${at}.items`).part : null };
  }
  path.delete(named);
  return present;
}

/** How the value of `model`'s property `name` is shown ({@link presentation}); it is always known, since the property is the model's. */
export function propertyPresentation(model: JsonSchema, name: string, reader: ShapeReader): JsonSchema {
  const target = schemaAt(modelShape(model, reader, "model"), [name], reader, "model");
  return presentation(target, reader, name) ?? {};
}

/** A member's title where its shape gives one, else its name — as the text a
 *  renderer translates, its context the titled node's. */
export function headerOf(name: string, target: Shape | undefined): TextRecord {
  const titled = target?.find(({ schema }) => typeof schema.title === "string");
  return titled ? schemaText(titled.schema.title, textContextOf(titled.schema)) : schemaText(name, null);
}

/** A column's header, one rule for every kind of column: the one written; else the title (or
 *  name) of the last member its chain reads; else the title of the shape it reads whole, or the
 *  empty text where it reads no shape — an expression, a fixed value. */
export function columnHeader(written: TextRecord | null | undefined, chain: { path: string[] } | undefined, target: Shape | undefined): TextRecord {
  if (written != null) return written;
  return headerOf(chain?.path[chain.path.length - 1] ?? "", target);
}

export function labelOf(name: string, property: JsonSchema | undefined): TextRecord {
  return typeof property?.title === "string"
    ? schemaText(property.title, textContextOf(property))
    : schemaText(name, null);
}

/** What a shape's values are shown as: the labels of the node its keywords
 *  are read from, the keywords beside a reference first. */
export function shapeLabels(target: Shape | undefined): ValueLabel[] {
  if (!target) return [];
  const merged: JsonSchema = {};
  for (const { schema } of [...target].reverse()) Object.assign(merged, schema);
  return labelsOf(merged);
}

/** The keywords of a shape's layers merged, the ones beside a reference winning: the schema a
 *  renderer binds a root's values by, self-contained ({@link closeSchema}). */
export function mergedSchema(target: Shape | undefined, reader: ShapeReader): JsonSchema | undefined {
  if (!target) return undefined;
  const closer = new SchemaCloser(reader.ctx);
  const merged: JsonSchema = {};
  for (const { schema, root } of [...target].reverse()) Object.assign(merged, closer.walk(schema, root, target.length === 1 && schema === root));
  if (Object.keys(merged).length === 0) return undefined;
  return closer.finish(merged);
}

/** `node`, read in `document`, as a schema that needs nothing else to be read: every reference
 *  followed and inlined, a shape that leads back to itself kept finite as a local `$defs` entry,
 *  a value type in its plain JSON form and an untyped numeric enum in the plain `type` it stands for. The names of the
 *  entries come from the order the walk meets them, so the same shapes are the same text. */
export function closeSchema(node: JsonSchema, document: JsonSchema, ctx: ResourceContext): JsonSchema {
  const closer = new SchemaCloser(ctx);
  return closer.finish(closer.walk(node, document, node === document) as JsonSchema);
}

const DATA_KEYWORDS = new Set(["enum", "const", "default", "examples"]);
const ROOT_ENTRY = "Root";

/** The local references a schema's node holds: into its document, or `#` for the root itself. */
function localReferences(node: unknown, found: Set<string> = new Set()): Set<string> {
  if (Array.isArray(node)) node.forEach((member) => localReferences(member, found));
  else if (isNode(node)) {
    for (const [keyword, value] of Object.entries(node)) {
      if (keyword === "$ref" && typeof value === "string") {
        if (value.startsWith("#")) found.add(value);
      }
      else if (!DATA_KEYWORDS.has(keyword)) localReferences(value, found);
    }
  }
  return found;
}

function retargeted(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(retargeted);
  if (!isNode(node)) return node;
  return Object.fromEntries(
    Object.entries(node).map(([keyword, value]) => [
      keyword,
      keyword === "$ref" && value === "#" ? `#/$defs/${ROOT_ENTRY}` : DATA_KEYWORDS.has(keyword) ? value : retargeted(value),
    ]),
  );
}

/** A node taken out of a closed schema, as a schema that needs nothing else to be read: the
 *  `$defs` entries it reaches, and the root where it leads back to it, travel with it. */
export function fragmentSchema(fragment: JsonSchema, root: JsonSchema): JsonSchema {
  const entries = (root.$defs ?? {}) as Record<string, unknown>;
  const reached = new Set<string>();
  const pending = [...localReferences(fragment)];
  while (pending.length > 0) {
    const reference = pending.pop()!;
    if (reached.has(reference)) continue;
    const name = reference === "#" ? ROOT_ENTRY : reference.startsWith("#/$defs/") ? reference.slice("#/$defs/".length) : undefined;
    const target = reference === "#" ? { ...root, $defs: undefined } : name === undefined ? undefined : entries[name];
    if (target === undefined) continue;
    reached.add(reference);
    pending.push(...localReferences(target));
  }
  if (reached.size === 0) return fragment;
  const defs: Record<string, unknown> = {};
  for (const reference of reached) {
    if (reference === "#") {
      const { $defs: omitted, ...rest } = root;
      defs[ROOT_ENTRY] = retargeted(rest);
    } else defs[reference.slice("#/$defs/".length)] = retargeted(entries[reference.slice("#/$defs/".length)]);
  }
  return { ...(retargeted(fragment) as JsonSchema), $defs: defs };
}

const SCHEMA_MAPS = new Set(["properties", "patternProperties", "dependencies"]);
const SCHEMA_ONE = new Set(["additionalProperties", "additionalItems", "not", "if", "then", "else", "contains", "propertyNames"]);
const SCHEMA_LISTS = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const REGISTRIES = new Set(["$defs", "definitions", "$id", "$schema"]);

class SchemaCloser {
  private readonly defs: Record<string, JsonSchema | boolean> = {};
  private readonly names = new Map<string, string>();
  private readonly documents = new Map<object, number>();
  private readonly open = new Set<string>();
  private readonly needed = new Set<string>();
  private rootKey: string | undefined;

  constructor(private readonly ctx: ResourceContext) {}

  private keyOf(document: object, pointer: string): string {
    let id = this.documents.get(document);
    if (id === undefined) this.documents.set(document, (id = this.documents.size));
    return `${id}#${pointer}`;
  }

  private nameOf(key: string): string {
    let name = this.names.get(key);
    if (name === undefined) this.names.set(key, (name = `S${this.names.size}`));
    return name;
  }

  /** Attaches the entries the walk made. */
  finish(schema: JsonSchema): JsonSchema {
    return Object.keys(this.defs).length === 0 ? schema : { ...schema, $defs: this.defs };
  }

  walk(node: unknown, document: JsonSchema, isRoot = false): JsonSchema | boolean {
    if (isRoot && this.rootKey === undefined) this.rootKey = this.keyOf(document, "");
    if (typeof node === "boolean") return node;
    if (!isNode(node)) return {};
    const { $ref: ref, ...rest } = node;
    if (typeof ref !== "string") return this.normalized(this.keywords(rest, document));
    const own = this.keywords(rest, document);
    const target = this.resolve(ref, document);
    if (target === undefined) return { ...own, $ref: ref };
    let body: JsonSchema | boolean;
    if (target.key === this.rootKey) body = { $ref: "#" };
    else if (this.open.has(target.key)) {
      this.needed.add(target.key);
      body = { $ref: `#/$defs/${this.nameOf(target.key)}` };
    } else if (this.names.has(target.key) && this.nameOf(target.key) in this.defs) {
      body = { $ref: `#/$defs/${this.nameOf(target.key)}` };
    } else {
      this.open.add(target.key);
      const inner = this.walk(target.node, target.document);
      this.open.delete(target.key);
      if (this.needed.has(target.key)) {
        this.defs[this.nameOf(target.key)] = inner;
        body = { $ref: `#/$defs/${this.nameOf(target.key)}` };
      } else body = inner;
    }
    if (Object.keys(own).length === 0) return body;
    return typeof body === "boolean" ? (body ? own : false) : this.normalized({ ...body, ...own });
  }

  private resolve(ref: string, document: JsonSchema): { node: unknown; document: JsonSchema; key: string } | undefined {
    const hash = ref.indexOf("#");
    const name = hash < 0 ? ref : ref.slice(0, hash);
    const pointer = hash < 0 ? "" : ref.slice(hash + 1);
    const named = name === "" ? document : this.ctx.lookupSchema(name);
    if (!isNode(named)) return undefined;
    const node = atPointer(named, pointer);
    if (!isNode(node) && typeof node !== "boolean") return undefined;
    return { node, document: named, key: this.keyOf(named, pointer) };
  }

  private keywords(node: JsonSchema, document: JsonSchema): JsonSchema {
    const out: JsonSchema = {};
    for (const [keyword, value] of Object.entries(node)) {
      if (REGISTRIES.has(keyword)) continue;
      if (SCHEMA_MAPS.has(keyword) && isNode(value)) {
        out[keyword] = Object.fromEntries(Object.entries(value).map(([name, member]) => [name, this.walk(member, document)]));
      } else if (SCHEMA_ONE.has(keyword) || (keyword === "items" && !Array.isArray(value))) out[keyword] = this.walk(value, document);
      else if ((SCHEMA_LISTS.has(keyword) || keyword === "items") && Array.isArray(value)) out[keyword] = value.map((member) => this.walk(member, document));
      else out[keyword] = value;
    }
    return out;
  }

  /** A value type in its plain JSON form — what its values are written as, its `x-telo-type` dropped — and an untyped numeric enum or constant in the `type` it stands for. */
  private normalized(source: JsonSchema): JsonSchema {
    const node = plainSchemaNode(source, (sub) => sub);
    if (node.type !== undefined) return node;
    const values: unknown[] | undefined = Array.isArray(node.enum) ? node.enum : "const" in node ? [node.const] : undefined;
    const numbers = values?.filter((value) => value !== null);
    if (!numbers || numbers.length === 0 || !numbers.every((value) => typeof value === "number")) return node;
    const type = numbers.every((value) => Number.isInteger(value)) ? "integer" : "number";
    return { ...node, type: numbers.length === values!.length ? type : [type, "null"] };
  }
}
