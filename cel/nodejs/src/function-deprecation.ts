/**
 * A deprecated registration and the expression written in its place.
 *
 * A deprecation names its replacement as CEL in which `_0`, `_1`, … stand for the call's
 * values in written order, a receiver first. The checker instantiates it at each call with
 * the call's own value trees, so the warning names what to write and its fix is that
 * expression in the call's place. The fix is offered only where every name the replacement
 * reads beside its placeholders is declared, since a replacement reading a name the site
 * does not hold would trade a warning for an error.
 */

import { parseExpression } from "./cel-expression.js";
import { rootReferences } from "./root-references.js";
import type { CelSignature } from "./signature.js";
import type { CelIdentNode, CelNode } from "./syntax-tree.js";

/** What a registration carries when it is deprecated. */
export interface FunctionDeprecation {
  /** What is wrong with the function, in the registrar's voice. */
  readonly reason: string;
  /** The CEL written in its place, `_0`, `_1`, … naming the call's values. */
  readonly replacedBy: string;
}

const PLACEHOLDER = /^_(0|[1-9][0-9]*)$/;

/** The value a placeholder names, by position, or undefined for any other name. */
function placeholderIndex(name: string): number | undefined {
  const match = PLACEHOLDER.exec(name);
  return match ? Number(match[1]) : undefined;
}

/** Why a deprecation cannot be registered for `signature`, or undefined when it can. */
export function deprecationRefusal(signature: CelSignature, deprecation: FunctionDeprecation): string | undefined {
  if (typeof deprecation.reason !== "string" || deprecation.reason.length === 0) {
    return "its deprecation gives no reason";
  }
  const template = parseExpression(deprecation.replacedBy);
  if (template.diagnostics.length > 0) {
    return `its replacement ${JSON.stringify(deprecation.replacedBy)} does not read: ${template.diagnostics[0]!.message}`;
  }
  const values = (signature.receiver ? 1 : 0) + signature.parameters.length;
  for (const name of rootReferences(template.root)) {
    const at = placeholderIndex(name);
    if (at !== undefined && at >= values) {
      return `its replacement names ${name}, and the call has ${values} value${values === 1 ? "" : "s"}`;
    }
  }
  return undefined;
}

/** A deprecation's replacement, read. */
export interface ReadReplacement {
  readonly root: CelNode;
  /** The names it reads beside its placeholders. */
  readonly reads: readonly string[];
}

/** The replacement a registered deprecation names, read once it was admitted. */
export function readReplacement(deprecation: FunctionDeprecation): ReadReplacement {
  const root = parseExpression(deprecation.replacedBy).root;
  return { root, reads: rootReferences(root).filter((name) => placeholderIndex(name) === undefined) };
}

/** The replacement with each placeholder replaced by the call's value tree at its position. */
export function instantiateReplacement(root: CelNode, values: readonly CelNode[]): CelNode {
  return replaceIdents(root, (node) => {
    const at = node.absolute ? undefined : placeholderIndex(node.name);
    return at === undefined ? undefined : values[at];
  });
}

/** The tree with each identifier `replace` answers a node for replaced by that node. */
export function replaceIdents(root: CelNode, replace: (node: CelIdentNode) => CelNode | undefined): CelNode {
  const map = (node: CelNode): CelNode => {
    switch (node.kind) {
      case "ident":
        return replace(node) ?? node;
      case "literal":
      case "unparsed":
        return node;
      case "list":
        return { ...node, elements: node.elements.map((element) => ({ ...element, value: map(element.value) })) };
      case "map":
        return { ...node, entries: node.entries.map((entry) => ({ ...entry, key: map(entry.key), value: map(entry.value) })) };
      case "struct":
        return { ...node, entries: node.entries.map((entry) => ({ ...entry, value: map(entry.value) })) };
      case "select":
        return { ...node, operand: map(node.operand) };
      case "index":
        return { ...node, operand: map(node.operand), index: map(node.index) };
      case "call":
      case "qcall":
        return { ...node, args: node.args.map(map) };
      case "receiverCall":
        return { ...node, receiver: map(node.receiver), args: node.args.map(map) };
      case "unary":
        return { ...node, operand: map(node.operand) };
      case "binary":
        return { ...node, left: map(node.left), right: map(node.right) };
      case "conditional":
        return { ...node, condition: map(node.condition), whenTrue: map(node.whenTrue), whenFalse: map(node.whenFalse) };
    }
  };
  return map(root);
}
