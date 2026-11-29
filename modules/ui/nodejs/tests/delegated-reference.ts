import { CelEnvironment, CelEvaluationError, celResultToPlainJson, parseSyntax, plainMemberChain, representBySchema } from "@telorun/cel";

/** The reference reading of the delegated-outcome rule, over the engine's own backend: what the
 *  conformance rows hold every renderer to. A renderer's evaluator is a different implementation
 *  of the same three outcomes. */
export type Outcome = { outcome: "value"; value: unknown } | { outcome: "nothing" } | { outcome: "failure"; code?: string };

export type Site = "any" | "boolean";

const environment = new CelEnvironment({ unlistedVariablesAreDyn: true });

function walk(roots: Record<string, unknown>, root: string, path: readonly string[]): unknown {
  let at: unknown = roots[root];
  for (const key of path) {
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, key)) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}

export function evaluateDelegated(
  expression: string,
  roots: Record<string, unknown>,
  schemas: Record<string, unknown> = {},
  site: Site = "any",
): Outcome {
  const chain = plainMemberChain(parseSyntax(expression).root);
  if (chain) {
    const read = walk(roots, chain.root, chain.path);
    return read === undefined || read === null ? { outcome: "nothing" } : usable(read, site);
  }
  const bound: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(roots)) bound[name] = Object.hasOwn(schemas, name) ? representBySchema(value, schemas[name]) : value;
  let result: unknown;
  try {
    result = environment.compile(expression).evaluate(bound);
  } catch (error) {
    if (error instanceof CelEvaluationError) return { outcome: "failure", code: error.code };
    throw error;
  }
  const plain = celResultToPlainJson(result);
  return plain === null ? { outcome: "nothing" } : usable(plain, site);
}

function usable(value: unknown, site: Site): Outcome {
  if (site === "boolean" && typeof value !== "boolean") return { outcome: "failure" };
  return { outcome: "value", value };
}
