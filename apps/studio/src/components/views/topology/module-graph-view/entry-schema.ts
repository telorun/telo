import { collectProperties, selectUnionBranch } from "@telorun/analyzer";
import { isRecord } from "../../../../lib/utils";
import { parseConcretePath } from "../../../../lib/concrete-path";
import { resolveRef } from "../../../../schema-utils";

/**
 * The schema of ONE entry of an ordered array — a boot target, a mount, a
 * route, a step — resolved against the kind that declares the array.
 *
 * A row IS that entry, so it is what a click on the row should open: the entry
 * carries the configuration a reader came for (`when:`, `inputs:`, `retry:`, a
 * route's `path` and `method`), while the resource at the far end has a box of
 * its own. It is also always in THIS module's YAML, which the resource may not
 * be.
 *
 * **The union is resolved by the VALUE, not offered as a choice.** A boot target
 * is a union — a bare reference, a gated `ref:`, an invoke step — and so is the
 * shared step grammar. Which one an entry IS, is decided by what is written
 * there, and the analyzer already answers that for the kernel
 * (`selectUnionBranch`), so the panel and the runtime cannot disagree about
 * which branch a value was written against. Offering the choice instead would
 * mean a variant picker in the form and a second answer to the same question.
 */

/** Follow a `$ref` to the schema it names, or give up: the caller's answer to
 *  "cannot resolve" is to show the host instead. */
function deref(node: unknown, root: Record<string, unknown>): Record<string, unknown> | undefined {
  const resolved = resolveRef(node, root);
  return isRecord(resolved) ? resolved : undefined;
}

/**
 * Walk a CONCRETE array path (`targets`, `routes`, `steps[0].do`) to the array
 * it names, then to the shape of one of its entries.
 *
 * Concrete rather than a slot path because that is what a row carries, and an
 * index means "descend into the element" — `steps[0].do` is the `do` of a step,
 * so the walk enters `items` before reading the next property.
 */
export function entrySchemaFor(
  kindSchema: Record<string, unknown> | undefined,
  arrayPath: string,
  /** The entry as written, which decides which branch of a union it is. */
  value: unknown,
): Record<string, unknown> | undefined {
  if (!kindSchema) return undefined;
  let node: Record<string, unknown> | undefined = kindSchema;
  for (const key of parseConcretePath(arrayPath)) {
    // Through the analyzer's own rule, because an intermediate node may be a
    // UNION: the step an inner body hangs off is one, so reading `properties`
    // alone stopped the walk at the first nesting level. `collectProperties`
    // contributes a branch's property when no branch already declared it, which
    // is what "the `do` of a step" means when only one branch has a `do`.
    node = typeof key === "number" ? deref(node.items, kindSchema) : deref(collectProperties(node)[key], kindSchema);
    if (!node) return undefined;
  }
  const items = deref(node.items, kindSchema);
  if (!items) return undefined;

  const branch = selectUnionBranch(items, value, kindSchema);
  // Renderable means an OBJECT with declared properties: the panel edits a
  // pointer's object body, so an entry written as a bare reference has no form
  // to show — and a union nothing selected is still the union, which the form
  // would render as no fields at all.
  if (!isRecord(branch) || !isRecord(branch.properties)) return undefined;
  return branch;
}
