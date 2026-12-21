/**
 * Typed values read out of a parsed page by CSS selectors: the extraction
 * `Html.Extraction` runs, and what a module holding an extraction's evaluated
 * `fields` runs through the `@telorun/html` code specifier.
 */
import { InvokeError, type UrlValue } from "@telorun/sdk";
import { toText } from "hast-util-to-text";
import { resolveReference } from "./base-url.js";
import { toHast, type HastTree } from "./hast-tree.js";
import type { ElementNode, HtmlNode, Parsed } from "./html-node.js";
import { findUnserializableIn, serializeNode } from "./html-serialization.js";
import { selectAll, type Scope } from "./selector-matcher.js";
import { indexTree, type TreeIndex } from "./tree-index.js";

/** What a field reads from each match. */
export type FieldType = "text" | "html" | "attr" | "url" | "number" | "integer";

/** One value to read, as the `Field` shape declares it, every expression
 *  already evaluated. */
export interface Field {
  readonly selector: string;
  readonly type?: FieldType;
  readonly attr?: string;
  readonly many?: boolean;
  readonly nullable?: boolean;
  readonly fields?: Readonly<Record<string, Field>>;
}

/** An extraction resource as its controller holds it: the fields it was
 *  declared with, evaluated. */
export interface ExtractionInstance {
  readonly fields: Readonly<Record<string, Field>>;
}

/** Whether `value` is an extraction instance — an object holding a `fields`
 *  map whose every entry names a `selector` — recognised by that shape, never
 *  by its class. */
export function isExtraction(value: unknown): value is ExtractionInstance {
  if (!value || typeof value !== "object") return false;
  const fields = (value as { fields?: unknown }).fields;
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return false;
  return Object.values(fields).every(
    (field) => !!field && typeof field === "object" && typeof (field as { selector?: unknown }).selector === "string",
  );
}

/** The page indexed for matching, as hast for the text rendering, and the
 *  path of each node from the document for a refusal to name. */
interface Tree {
  readonly index: TreeIndex;
  readonly hast: HastTree;
  readonly nodes: readonly HtmlNode[];
  readonly baseUrl: UrlValue | undefined;
  paths?: Map<HtmlNode, string>;
}

function pathOf(tree: Tree, node: HtmlNode): string {
  if (!tree.paths) {
    const paths = new Map<HtmlNode, string>();
    const visit = (nodes: readonly HtmlNode[], at: string) =>
      nodes.forEach((child, i) => {
        const path = `${at}[${i}]`;
        paths.set(child, path);
        if (child.type === "element") visit(child.children, `${path}.children`);
      });
    visit(tree.nodes, "nodes");
    tree.paths = paths;
  }
  return tree.paths.get(node)!;
}

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const INTEGER = /^[+-]?\d+$/;

/** A match's value, or undefined when the match does not carry it. */
function valueOf(field: Field, path: string, node: ElementNode, tree: Tree, label: string): unknown {
  const match = tree.hast.hastOf.get(node)!;
  switch (field.type) {
    case "html": {
      const problem = findUnserializableIn(node, pathOf(tree, node));
      if (problem) {
        throw new InvokeError(
          "ERR_HTML_NOT_SERIALIZABLE",
          `${label}field '${path}' reads markup, but ${problem.path} cannot be written as markup that reads back unchanged — ${problem.reason}.`,
          { field: path, path: problem.path },
        );
      }
      return serializeNode(node, undefined);
    }
    case "attr":
      return Object.hasOwn(node.attrs, field.attr!) ? node.attrs[field.attr!] : undefined;
    case "url": {
      if (!Object.hasOwn(node.attrs, field.attr!)) return undefined;
      const written = node.attrs[field.attr!]!;
      const resolved = resolveReference(written.trim(), tree.baseUrl);
      if (resolved !== undefined) return resolved;
      throw new InvokeError(
        "ERR_HTML_FIELD_CONVERSION",
        `${label}field '${path}' read ${JSON.stringify(written)} from '${field.attr}', which is not a URL${
          tree.baseUrl === undefined ? " (the document has no base URL to resolve it against)" : ""
        }.`,
        { field: path, text: written },
      );
    }
    case "number":
    case "integer": {
      const text = toText(match).trim();
      if (field.type === "number" ? NUMBER.test(text) : INTEGER.test(text)) {
        if (field.type === "number") return Number(text);
        const whole = BigInt(text);
        return whole >= BigInt(Number.MIN_SAFE_INTEGER) && whole <= BigInt(Number.MAX_SAFE_INTEGER)
          ? Number(whole)
          : whole;
      }
      throw new InvokeError(
        "ERR_HTML_FIELD_CONVERSION",
        `${label}field '${path}' matched ${JSON.stringify(text)}, which is not ${
          field.type === "number" ? "a number" : "an integer"
        }.`,
        { field: path, text },
      );
    }
    default:
      return toText(match);
  }
}

function extractField(field: Field, path: string, scope: Scope, tree: Tree, label: string): unknown {
  const matches = selectAll(field.selector, tree.index, scope);
  const one = (match: ElementNode): unknown =>
    field.fields ? extractRecord(field.fields, path, match, tree, label) : valueOf(field, path, match, tree, label);
  if (field.many) {
    return matches.map(one).filter((value) => value !== undefined);
  }
  const value = matches.length > 0 ? one(matches[0]!) : undefined;
  if (value !== undefined) return value;
  if (field.nullable) return null;
  throw new InvokeError(
    "ERR_HTML_FIELD_MISSING",
    `${label}field '${path}' (selector ${JSON.stringify(field.selector)}) matched ${
      field.type === "attr" && matches.length > 0
        ? `an element without '${field.attr}'`
        : "nothing"
    }. Declare it 'nullable: true' when it may be absent.`,
    { field: path },
  );
}

function extractRecord(
  fields: Readonly<Record<string, Field>>,
  prefix: string,
  scope: Scope,
  tree: Tree,
  label: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(fields)) {
    const path = prefix ? `${prefix}.${name}` : name;
    out[name] = extractField(field, path, scope, tree, label);
  }
  return out;
}

/**
 * The values `fields` read from `document`, by field name: each a match's text,
 * markup, attribute, resolved link or number, a list for `many`, `null` for a
 * `nullable` field matching nothing, a record for nested `fields`. Throws
 * `ERR_HTML_FIELD_MISSING`, `ERR_HTML_FIELD_CONVERSION` or
 * `ERR_HTML_NOT_SERIALIZABLE`, each with `data.field` the field's dotted path;
 * `label`, where given, names who extracts at the start of each message.
 */
export function extractFields(
  fields: Readonly<Record<string, Field>>,
  document: Parsed,
  label?: string,
): Record<string, unknown> {
  const tree: Tree = { index: indexTree(document.nodes), hast: toHast(document.nodes), nodes: document.nodes, baseUrl: document.baseUrl };
  return extractRecord(fields, "", "root", tree, label === undefined ? "" : `${label}: `);
}
