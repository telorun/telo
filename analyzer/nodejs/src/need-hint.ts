/**
 * THE ONE READER wording a read written under the wrong root of the two: a need
 * read as `resources.<name>`, a resource as `needs.<name>`. The field check and
 * the choice check both take it, each by the name the expression reads — never
 * by how it spells the read — and it says nothing where the other root is not
 * readable or does not hold the name.
 *
 * Browser-safe.
 */
import { rootMemberReads, type CelNode } from "@telorun/cel";
import { withheldReason } from "./context-withheld.js";

/** The properties of the context a site is read in, or of the kernel globals. */
type Roots = { readonly [root: string]: unknown } | undefined;

const holds = (root: unknown, name: string): boolean => {
  const properties = (root as { properties?: unknown } | undefined)?.properties;
  return !!properties && typeof properties === "object" && Object.hasOwn(properties, name);
};

/** Whether `name` is a need, read as `needs.<name>` where `roots` are in scope. */
export function readsAsNeed(roots: Roots, name: string): boolean {
  return withheldReason(roots?.needs) === undefined && holds(roots?.needs, name);
}

/** `'site' is a need — write 'needs.site'`. */
export function needHint(name: string): string {
  return `'${name}' is a need — write 'needs.${name}'`;
}

/** {@link needHint} for a choice, which can decide on the need's presence. */
export function needChoiceHint(name: string): string {
  return `${needHint(name)} ('needs.${name} != null' tests its presence)`;
}

/**
 * What a read of `<root>.<name>`, a member its root does not hold, is refused
 * with when the other root holds it; undefined when it does not, and the
 * ordinary refusal stands. `declared` are the module's own globals, whose
 * `resources` says what a site withholding that root cannot read.
 */
export function misplacedReadMessage(root: string, name: string, roots: Roots, declared: Roots): string | undefined {
  const notDefined = `'${root}.${name}' is not defined`;
  if (root === "resources") return readsAsNeed(roots, name) ? `${notDefined}: ${needHint(name)}` : undefined;
  if (root !== "needs") return undefined;
  const withheld = withheldReason(roots?.resources);
  if (withheld === undefined) {
    return holds(roots?.resources, name) ? `${notDefined}: '${name}' is a resource — write 'resources.${name}'` : undefined;
  }
  return holds(declared?.resources, name)
    ? `${notDefined}: '${name}' is a resource, and 'resources' is not available here: ${withheld}`
    : undefined;
}

/**
 * The reason a read of the withheld `resources` root is refused with, where the
 * expression reads a need under it: `reason`, and the need's own root in place
 * of `repair` — the way around the refusal, which stays for any other name read.
 */
export function withheldResourcesReason(
  reason: string,
  repair: string,
  trees: readonly CelNode[],
  roots: Roots,
): string {
  const names = new Set<string>();
  let others = false;
  for (const read of trees.flatMap((tree) => rootMemberReads(tree, "resources"))) {
    const name = read.steps[0]?.key;
    if (typeof name === "string" && readsAsNeed(roots, name)) names.add(name);
    else others = true;
  }
  if (names.size === 0) return reason;
  const suffix = `; ${repair}`;
  const why = reason.endsWith(suffix) ? reason.slice(0, -suffix.length) : reason;
  return `${why}; ${[...names].map(needHint).join("; ")}${others && why !== reason ? suffix : ""}`;
}
