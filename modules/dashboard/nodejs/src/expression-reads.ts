import { parseSyntax, rootMemberReads } from "@telorun/cel";
import { getRefIdentity } from "@telorun/sdk";
import { isMapping } from "./document-text.js";

/** The source of an expression, in each of the forms a declaration holds one. */
function sourceOf(value: object): { source: string | undefined; roots?: readonly string[] } | undefined {
  const held = value as { __compiled?: unknown; __tagged?: unknown; source?: string; refs?: readonly string[]; expression?: unknown };
  if (held.__compiled === true || held.__tagged === true) return { source: held.source, ...(held.refs && { roots: held.refs }) };
  return typeof held.expression === "string" ? { source: held.expression } : undefined;
}

/**
 * The members of a root the expressions anywhere in a value read, out of
 * `known`: all of them for one that reads the root as a whole, or whose text is
 * no single expression.
 */
export function membersRead(value: unknown, root: string, known: readonly string[]): Set<string> {
  const found = new Set<string>();
  const visit = (at: unknown): void => {
    if (typeof at !== "object" || at === null) return;
    const expression = sourceOf(at);
    if (expression) {
      if (expression.roots && !expression.roots.includes(root)) return;
      const parsed = parseSyntax(expression.source ?? "");
      if (parsed.diagnostics.length > 0) {
        for (const name of known) found.add(name);
        return;
      }
      for (const { steps, whole } of rootMemberReads(parsed.root, root)) {
        const read = whole ? known : [steps[0]!.key];
        for (const name of read) if (typeof name === "string" && known.includes(name)) found.add(name);
      }
    } else if (Array.isArray(at)) at.forEach(visit);
    else if (isMapping(at) && !getRefIdentity(at)) Object.values(at).forEach(visit);
  };
  visit(value);
  return found;
}
