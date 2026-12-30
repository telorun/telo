import { InvokeError, readUrlText, resolveUrl, type UrlValue } from "@telorun/sdk";
import { prefixesOf } from "./match-pattern.js";
import { XML_NS } from "./sax-session.js";
import { serializeNode } from "./serialize.js";
import { readTimestamp } from "./timestamp.js";
import * as xpath from "./xpath-engine.js";
import {
  xmlError,
  ERR_XML_FIELD_CONVERSION,
  ERR_XML_FIELD_MISSING,
  ERR_XML_PREFIX_UNDECLARED,
  ERR_XML_SELECTOR_INVALID,
} from "./xml-error.js";

export type FieldType = "text" | "number" | "integer" | "boolean" | "timestamp" | "url" | "xml";

export interface FieldSpec {
  select: string;
  type?: FieldType;
  many?: boolean;
  nullable?: boolean;
  fields?: Record<string, FieldSpec>;
}

interface CompiledField {
  name: string;
  path: string;
  select: string;
  expression: xpath.XPathEvaluator;
  type?: FieldType;
  many: boolean;
  nullable: boolean;
  fields?: CompiledField[];
}

/** Where a record sits in its document, so a relative URL resolves against what `xml:base` and the caller say. */
export interface RecordContext {
  /** The base in force around the record element. */
  readonly base: UrlValue | undefined;
}

/** The field a failure thrown here is about: its dotted path and its select as written. */
export interface FieldFailure {
  readonly field: string;
  readonly selector: string;
}

const failures = new WeakMap<InvokeError, FieldFailure>();

/** What `error` says about a field, when a record read threw it; else undefined. */
export function fieldFailureOf(error: unknown): FieldFailure | undefined {
  return error instanceof InvokeError ? failures.get(error) : undefined;
}

function fieldError(field: CompiledField, code: string, message: string, data: Record<string, unknown>): InvokeError {
  const error = xmlError(code, message, data);
  failures.set(error, { field: field.path, selector: field.select });
  return error;
}

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const INTEGER = /^[+-]?\d+$/;

export function compileFields(
  fields: Record<string, FieldSpec>,
  namespaces: Readonly<Record<string, string>>,
  label: string,
  prefix = "",
): CompiledField[] {
  return Object.entries(fields).map(([name, spec]) => {
    const path = prefix ? `${prefix}.${name}` : name;
    for (const used of prefixesOf(spec.select)) {
      if (used !== "xml" && !Object.hasOwn(namespaces, used)) {
        throw xmlError(ERR_XML_PREFIX_UNDECLARED, `${label}: field '${path}' selects with the prefix '${used}', which 'namespaces' does not declare.`, { field: path, prefix: used });
      }
    }
    let expression: xpath.XPathEvaluator;
    try {
      expression = xpath.parse(spec.select);
    } catch (error) {
      throw xmlError(ERR_XML_SELECTOR_INVALID, `${label}: field '${path}' has an invalid select ${JSON.stringify(spec.select)}: ${(error as Error).message}`, { field: path });
    }
    return {
      name,
      path,
      select: spec.select,
      expression,
      ...(spec.type ? { type: spec.type } : {}),
      many: spec.many ?? false,
      nullable: spec.nullable ?? false,
      ...(spec.fields ? { fields: compileFields(spec.fields, namespaces, label, path) } : {}),
    };
  });
}

/** What a select yields: nodes, or the one string, number or boolean an expression computes. */
type Item = { node: Node } | { scalar: string };

function itemsOf(field: CompiledField, context: Node, namespaces: Record<string, string>): Item[] {
  const result = field.expression.evaluate({ node: context, namespaces }) as unknown as {
    toArray?: () => Node[];
    stringValue(): string;
  };
  if (typeof result.toArray === "function") return result.toArray().map((node) => ({ node }));
  return [{ scalar: result.stringValue() }];
}

function elementOf(node: Node): Element | undefined {
  const owner = node.nodeType === 2 ? (node as Attr).ownerElement : node.nodeType === 1 ? (node as Element) : node.parentNode;
  return owner && owner.nodeType === 1 ? (owner as Element) : undefined;
}

function resolveReference(reference: string, base: UrlValue | undefined): UrlValue | undefined {
  if (base !== undefined) return resolveUrl(base, reference);
  const read = readUrlText(reference);
  return "value" in read ? read.value : undefined;
}

/** The base in force at `node`: the record's context, then each `xml:base` from the record element down. */
function baseAt(node: Node | undefined, context: RecordContext): UrlValue | undefined {
  const chain: Element[] = [];
  for (let at = node ? elementOf(node) : undefined; at; at = at.parentNode?.nodeType === 1 ? (at.parentNode as Element) : undefined) {
    chain.unshift(at);
  }
  let base = context.base;
  for (const element of chain) {
    const written = element.getAttributeNS(XML_NS, "base");
    if (written) base = resolveReference(written.trim(), base) ?? base;
  }
  return base;
}

export function extractRecord(
  fields: readonly CompiledField[],
  record: Element,
  namespaces: Record<string, string>,
  context: RecordContext,
  label: string,
): Record<string, unknown> {
  const conversion = (field: CompiledField, text: string, what: string, extra = "") =>
    fieldError(field, ERR_XML_FIELD_CONVERSION, `${label}: field '${field.path}' read ${JSON.stringify(text)}, which is not ${what}${extra}.`, { field: field.path, text });

  function valueOf(field: CompiledField, item: Item): unknown {
    const text = "scalar" in item ? item.scalar : (item.node.textContent ?? "");
    switch (field.type) {
      case "number":
      case "integer": {
        const trimmed = text.trim();
        if (field.type === "number") {
          if (NUMBER.test(trimmed)) return Number(trimmed);
          throw conversion(field, text, "a number");
        }
        if (!INTEGER.test(trimmed)) throw conversion(field, text, "an integer");
        const whole = BigInt(trimmed);
        return whole >= BigInt(Number.MIN_SAFE_INTEGER) && whole <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(whole) : whole;
      }
      case "boolean": {
        const trimmed = text.trim();
        if (trimmed === "true" || trimmed === "1") return true;
        if (trimmed === "false" || trimmed === "0") return false;
        throw conversion(field, text, "a boolean (true, false, 1 or 0)");
      }
      case "timestamp": {
        const instant = readTimestamp(text);
        if (instant !== undefined) return instant;
        throw conversion(field, text, "an XML Schema dateTime, date or W3C-DTF timestamp");
      }
      case "url": {
        const base = baseAt("node" in item ? item.node : undefined, context);
        const resolved = resolveReference(text.trim(), base);
        if (resolved !== undefined) return resolved;
        throw conversion(field, text, "a URL", base === undefined ? " (no xml:base or baseUrl to resolve it against)" : "");
      }
      case "xml": {
        if (!("node" in item) || item.node.nodeType === 2 || item.node.nodeType === 9) {
          throw conversion(field, text, "markup (select an element, text, comment or processing instruction)");
        }
        return serializeNode(item.node);
      }
      default:
        return text;
    }
  }

  function readField(field: CompiledField, scope: Node): unknown {
    const items = itemsOf(field, scope, namespaces);
    const one = (item: Item): unknown => {
      if (!field.fields) return valueOf(field, item);
      if (!("node" in item) || item.node.nodeType !== 1) {
        throw conversion(field, "scalar" in item ? item.scalar : "", "an element, which a nested record reads");
      }
      return readFields(field.fields, item.node);
    };
    if (field.many) return items.map(one);
    if (items.length > 0) return one(items[0]!);
    if (field.nullable) return null;
    throw fieldError(
      field,
      ERR_XML_FIELD_MISSING,
      `${label}: field '${field.path}' (select ${JSON.stringify(field.select)}) matched nothing. Declare it 'nullable: true' when it may be absent.`,
      { field: field.path },
    );
  }

  function readFields(list: readonly CompiledField[], scope: Node): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const field of list) out[field.name] = readField(field, scope);
    return out;
  }

  return readFields(fields, record);
}
