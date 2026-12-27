import { parseSyntax, rootReferences, type CelNode } from "@telorun/cel";
import type { Style } from "./node-placement.js";

/** Where the kernel read a delegated expression from. */
export interface Location {
  module: string;
  file: string;
  line: number;
  column: number;
}

/** A place: a root and the members read from it. */
export interface Chain {
  root: string;
  path: string[];
}

/** What a delegated field arrives as, and what a renderer is sent: an expression
 *  (`chain` present exactly when it is a plain member chain; `location` absent
 *  on one `ui` minted itself), a fixed value, or a map or list holding either. */
export type Binding =
  | { expression: string; location?: Location; chain?: Chain }
  | { value: unknown }
  | { map: Record<string, Binding> }
  | { list: Binding[] };

/** What a field that names a place arrives as: the path, or a fixed value. */
export type PathBinding = Chain | { value: unknown };

export interface StyleRule {
  by: Binding;
  cases: Record<string, Style>;
  default?: Style;
}

/** Whether an accessor field holds a path rather than a fixed value. */
export function isChain(binding: PathBinding): binding is Chain {
  return !("value" in binding);
}

/** The place a delegated value names, when it is exactly a plain member chain. */
export function chainOf(binding: Binding | null | undefined): Chain | undefined {
  return binding && "expression" in binding ? binding.chain : undefined;
}

/** Whether the binding was written as a literal, at every depth. */
export function isLiteral(binding: Binding): binding is { value: unknown } {
  return "value" in binding;
}

function leaves(binding: Binding, into: Array<Extract<Binding, { expression: string }>>): void {
  if ("expression" in binding) into.push(binding);
  else if ("map" in binding) for (const member of Object.values(binding.map)) leaves(member, into);
  else if ("list" in binding) for (const member of binding.list) leaves(member, into);
}

const parsed = new Map<string, CelNode>();

function treeOf(expression: string): CelNode {
  let tree = parsed.get(expression);
  if (!tree) parsed.set(expression, (tree = parseSyntax(expression).root));
  return tree;
}

/** The roots an expression reads anywhere in the value, from the engine's tree query. */
export function rootsRead(binding: Binding | null | undefined): ReadonlySet<string> {
  const found = new Set<string>();
  if (!binding) return found;
  const all: Array<Extract<Binding, { expression: string }>> = [];
  leaves(binding, all);
  for (const leaf of all) {
    for (const name of rootReferences(treeOf(leaf.expression))) found.add(name);
  }
  return found;
}

/** Whether any expression in the value reads the root. */
export function readsRoot(binding: Binding | null | undefined, root: string): boolean {
  return rootsRead(binding).has(root);
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KEYWORDS = new Set(["as", "break", "const", "continue", "else", "false", "for", "function", "if", "import", "in", "let", "loop", "namespace", "null", "package", "return", "true", "var", "void", "while"]);

/** The expression text for a member chain: a member that is no identifier is a backtick member. */
export function chainSource(chain: Chain): string {
  return [chain.root, ...chain.path.map((member) => (IDENTIFIER.test(member) && !KEYWORDS.has(member) ? member : `\`${member}\``))].join(".");
}

/** A delegated value `ui` makes itself from a place: delivered as the kernel delivers
 *  a plain chain, with no `location`. */
export function mintedChain(root: string, path: string[]): Binding {
  const chain = { root, path: [...path] };
  return { expression: chainSource(chain), chain };
}

/** A fixed value `ui` makes itself. */
export function mintedValue(value: unknown): Binding {
  return { value };
}
