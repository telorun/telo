import { parseSyntax, plainMemberChain, rootMemberReads, serializeTree, substituteRootMembers, type CelNode } from "@telorun/cel";
import { InvokeError, isTextRecord } from "@telorun/sdk";

const isMapping = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

const isExpression = (value: Record<string, unknown>): value is { expression: string } => typeof value.expression === "string";

/** A fixed value, whose data is never read as an expression. A part with a `value` of its own, such as the column of a table, holds an expression there. */
const isFixed = (value: Record<string, unknown>): boolean =>
  "value" in value && Object.keys(value).length === 1 && !(isMapping(value.value) && (isExpression(value.value) || isFixed(value.value)));

/** An expression as a page is handed one, with the place it names where it names nothing else. */
export function expression(source: string): { expression: string; chain?: { root: string; path: readonly string[] } } {
  const chain = plainMemberChain(parseSyntax(source).root);
  return { expression: source, ...(chain && { chain: { root: chain.root, path: chain.path } }) };
}

/** The values written into the expressions of a part, by the root reading them. */
export interface WrittenRoots {
  /** The value a repeat draws the part for, which no page knows. */
  readonly repeat?: Readonly<Record<string, unknown>>;
  /** The parameters of a preview, which is answered whole; without them the page reads them from the answer of the nearest query. */
  readonly parameters?: Readonly<Record<string, unknown>>;
}

/** A part of a declaration as the page evaluates it. */
export function pageExpressions(value: unknown, roots: WrittenRoots = {}): unknown {
  if (Array.isArray(value)) return value.map((item) => pageExpressions(item, roots));
  if (!isMapping(value) || isTextRecord(value) || isFixed(value)) return value;
  if (isExpression(value)) return expression(overAnswer(withWritten(withWritten(value.expression, "repeat", roots.repeat), "parameters", roots.parameters)));
  // The settings of a published function are data, read by the function.
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, key === "props" ? member : pageExpressions(member, roots)]));
}

function withWritten(source: string, name: string, values: Readonly<Record<string, unknown>> | undefined): string {
  if (values === undefined) return source;
  const { root } = parseSyntax(source);
  if (rootMemberReads(root, name).length === 0) return source;
  const written = substituteRootMembers(root, name, values);
  if (!written.ok) throw new InvokeError("ERR_DASHBOARD_INVALID", `The expression \`${source}\` cannot be drawn here: ${written.reason}.`, { issues: [] });
  return serializeTree(written.tree);
}

function overAnswer(source: string): string {
  const { root } = parseSyntax(source);
  const places = rootMemberReads(root, "parameters").map(({ node }) => rootOf(node));
  if (places.length === 0) return source;
  const over = (prefix: string) =>
    places.reduceRight((text, { range: [start], absolute }) => `${text.slice(0, start)}${absolute ? `${prefix.replace(/\.$/, "")}` : prefix}${text.slice(start)}`, source);
  const written = over("data.");
  // Where the expression calls a value of its own `data`, the leading dot names the page's.
  return rootMemberReads(parseSyntax(written).root, "data").length === places.length ? written : over(".data.");
}

function rootOf(node: CelNode): Extract<CelNode, { kind: "ident" }> {
  let at = node;
  while (at.kind !== "ident") {
    if (at.kind === "select" || at.kind === "index") at = at.operand;
    else if (at.kind === "call") at = at.args[0]!;
    else throw new Error(`A read of a root is a '${at.kind}'.`);
  }
  return at;
}
