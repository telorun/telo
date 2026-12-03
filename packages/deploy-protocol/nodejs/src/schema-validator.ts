import { DEFINITIONS, QUERY_SCHEMAS } from "./generated/definitions.js";

/** The part of JSON Schema draft-07 the protocol's schema is written in. */
export interface SchemaNode {
  readonly $ref?: string;
  readonly type?: string | readonly string[];
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly pattern?: string;
  readonly format?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly properties?: Readonly<Record<string, SchemaNode>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean | SchemaNode;
  readonly propertyNames?: SchemaNode;
  readonly minProperties?: number;
  readonly maxProperties?: number;
  readonly dependencies?: Readonly<Record<string, readonly string[]>>;
  readonly items?: SchemaNode;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly uniqueItems?: boolean;
  readonly anyOf?: readonly SchemaNode[];
  readonly allOf?: readonly SchemaNode[];
  readonly not?: SchemaNode;
  readonly if?: SchemaNode;
  readonly then?: SchemaNode;
}

/** A keyword nothing here reads would pass silently, so it is refused where it is met. */
const READ = new Set(["$ref", "type", "const", "enum", "pattern", "format", "minLength", "maxLength", "minimum", "maximum", "properties", "required", "additionalProperties", "propertyNames", "minProperties", "maxProperties", "dependencies", "items", "minItems", "maxItems", "uniqueItems", "anyOf", "allOf", "not", "if", "then"]);

export interface Violation {
  /** A JSON Pointer into the value. */
  readonly pointer: string;
  readonly message: string;
}

const patterns = new Map<string, RegExp>();
function matches(pattern: string, text: string): boolean {
  let compiled = patterns.get(pattern);
  if (!compiled) patterns.set(pattern, (compiled = new RegExp(pattern, "u")));
  return compiled.test(text);
}

/** A request is refused for this many reasons at most, whatever it holds. */
const MAX_VIOLATIONS = 64;

const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/;

/** An RFC 3339 instant that exists: no 30 February, no 24:00, no leap second. */
function isInstant(text: string): boolean {
  const [year, month, day, hour, minute, second, offsetHour, offsetMinute] = (DATE_TIME.exec(text) ?? []).slice(1).map((part) => Number(part ?? 0)) as number[];
  if (year === undefined) return false;
  const days = month === 2 ? (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28) : [4, 6, 9, 11].includes(month!) ? 30 : 31;
  return month! >= 1 && month! <= 12 && day! >= 1 && day! <= days && hour! <= 23 && minute! <= 59 && second! <= 59 && offsetHour! <= 23 && offsetMinute! <= 59;
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function isOfType(value: unknown, type: string): boolean {
  switch (type) {
    case "object": return isObject(value);
    case "array": return Array.isArray(value);
    case "null": return value === null;
    case "integer": return Number.isSafeInteger(value);
    default: return typeof value === type;
  }
}

function escape(name: string): string {
  return name.replaceAll("~", "~0").replaceAll("/", "~1");
}

function visit(node: SchemaNode, value: unknown, pointer: string, found: Violation[]): void {
  for (const keyword of Object.keys(node)) if (!READ.has(keyword) && !keyword.startsWith("x-telo-")) throw new TypeError(`the schema keyword ${keyword} is not read`);
  if (node.format !== undefined && node.format !== "date-time") throw new TypeError(`the format ${node.format} is not read`);
  if (found.length >= MAX_VIOLATIONS) return;
  const say = (message: string, at = pointer): void => {
    if (found.length < MAX_VIOLATIONS) found.push({ pointer: at, message });
  };
  if (node.$ref !== undefined) visit(definition(node.$ref.slice("#/$defs/".length)), value, pointer, found);
  if (node.type !== undefined) {
    const types = [node.type].flat();
    if (!types.some((type) => isOfType(value, type as string))) return say(`is not ${types.join(" or ")}`);
  }
  if ("const" in node && value !== node.const) say(`is not ${JSON.stringify(node.const)}`);
  if (node.enum && !node.enum.includes(value)) say(`is none of ${node.enum.map((one) => JSON.stringify(one)).join(", ")}`);
  if (typeof value === "string") {
    const length = [...value].length;
    if (length < (node.minLength ?? 0)) say(`is shorter than ${node.minLength}`);
    if (length > (node.maxLength ?? Infinity)) say(`is longer than ${node.maxLength}`);
    if (node.pattern !== undefined && !matches(node.pattern, value)) say(`does not match ${node.pattern}`);
    if (node.format === "date-time" && !isInstant(value)) say("is no RFC 3339 instant");
  }
  if (typeof value === "number") {
    if (value < (node.minimum ?? -Infinity)) say(`is less than ${node.minimum}`);
    if (value > (node.maximum ?? Infinity)) say(`is more than ${node.maximum}`);
  }
  if (Array.isArray(value)) {
    if (value.length < (node.minItems ?? 0)) say(`has fewer than ${node.minItems} items`);
    if (value.length > (node.maxItems ?? Infinity)) say(`has more than ${node.maxItems} items`);
    if (node.uniqueItems && new Set(value.map(canonical)).size !== value.length) say("holds an item twice");
    if (node.items) value.forEach((item, at) => visit(node.items!, item, `${pointer}/${at}`, found));
  }
  if (isObject(value)) {
    const names = Object.keys(value);
    if (names.length < (node.minProperties ?? 0)) say(`has fewer than ${node.minProperties} members`);
    if (names.length > (node.maxProperties ?? Infinity)) say(`has more than ${node.maxProperties} members`);
    for (const name of node.required ?? []) if (!Object.hasOwn(value, name)) say("is missing", `${pointer}/${escape(name)}`);
    for (const [name, needed] of Object.entries(node.dependencies ?? {})) if (Object.hasOwn(value, name)) for (const other of needed) if (!Object.hasOwn(value, other)) say(`is missing beside ${name}`, `${pointer}/${escape(other)}`);
    for (const name of names) {
      const at = `${pointer}/${escape(name)}`;
      if (node.propertyNames) visit(node.propertyNames, name, at, found);
      const member = node.properties && Object.hasOwn(node.properties, name) ? node.properties[name] : undefined;
      if (member) visit(member, value[name], at, found);
      else if (node.additionalProperties === false) say("is not a member", at);
      else if (typeof node.additionalProperties === "object") visit(node.additionalProperties, value[name], at, found);
    }
  }
  for (const part of node.allOf ?? []) visit(part, value, pointer, found);
  if (node.anyOf) {
    const answers = node.anyOf.map((branch) => check(branch, value, pointer));
    if (!answers.some((answer) => answer.length === 0)) for (const { pointer: at, message } of closest(node.anyOf, answers, value)) say(message, at);
  }
  if (node.not && check(node.not, value, pointer).length === 0) say("is what it may not be");
  if (node.if && node.then && check(node.if, value, pointer).length === 0) visit(node.then, value, pointer, found);
}

/** One text for equal values, whatever the order of their members. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, member: unknown) => (isObject(member) ? Object.fromEntries(Object.entries(member).sort(([a], [b]) => (a < b ? -1 : 1))) : member));
}

/** The findings of the branch whose discriminator the value matches, else of the one with fewest. */
function closest(branches: readonly SchemaNode[], answers: readonly Violation[][], value: unknown): readonly Violation[] {
  const meant = branches.findIndex((branch) => isObject(value) && Object.entries(branch.properties ?? {}).some(([name, member]) => "const" in member && member.const === value[name]));
  return meant === -1 ? answers.reduce((best, answer) => (answer.length < best.length ? answer : best)) : answers[meant]!;
}

function check(node: SchemaNode, value: unknown, pointer: string): Violation[] {
  const found: Violation[] = [];
  visit(node, value, pointer, found);
  return found;
}

function definition(name: string): SchemaNode {
  const node = Object.hasOwn(DEFINITIONS, name) ? DEFINITIONS[name] : undefined;
  if (!node) throw new TypeError(`the schema has no definition ${name}`);
  return node;
}

/**
 * What is wrong with a value by a named definition of the schema; empty when it is valid, and never
 * more than 64. A host holds what it is sent to this; a client may hold what it is answered.
 */
export function violations(name: string, value: unknown): readonly Violation[] {
  return check(definition(name), value, "");
}

/** What is wrong with a request's query parameters, as `/query/<name>`. */
export function queryViolations(id: string, query: URLSearchParams): readonly Violation[] {
  const declared = QUERY_SCHEMAS[id] ?? {};
  const found: Violation[] = [];
  for (const name of new Set(query.keys())) {
    if (found.length >= MAX_VIOLATIONS) return found;
    const pointer = `/query/${escape(name)}`;
    const node = Object.hasOwn(declared, name) ? declared[name]! : undefined;
    const values = query.getAll(name);
    if (!node) found.push({ pointer, message: "is not a parameter" });
    else if (node.type === "array") visit(node, values, pointer, found);
    else if (values.length > 1) found.push({ pointer, message: "is given twice" });
    else visit(node, typed(node, values[0]!), pointer, found);
  }
  return found;
}

function typed(node: SchemaNode, text: string): unknown {
  if (node.type === "integer") return /^-?\d{1,15}$/.test(text) ? Number(text) : text;
  if (node.type === "boolean") return text === "true" ? true : text === "false" ? false : text;
  return text;
}
