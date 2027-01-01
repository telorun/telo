/**
 * WHAT A REGION SAYS OF EVERY ROOT IT DOES NOT DECLARE — the one reader of the
 * `additionalProperties` of an `x-telo-context`:
 *
 * - `{ x-telo-context-from-referrer: "*", x-telo-context-withheld: <reason> }`:
 *   a root nothing at the site binds is read as if it were declared with a named
 *   `x-telo-context-from-referrer` and the keys beside `"*"` — typed where the
 *   resource is placed, withheld where a placement binds none;
 * - `{ x-telo-context-withheld: <reason> }`: a barrier. Every root the region,
 *   and a region nested in it, does not declare is withheld with the reason —
 *   the ones a region enclosing it declares included.
 *
 * The innermost region saying either decides. Only roots bound by the regions
 * covering a slot travel, so a root of the kernel never does
 * ({@link inheritsRoot}). The typing is the scope rule's
 * (`CelScopeResolver.siteVariants`); which roots a chain at a named or delegated
 * field may start at, {@link rootsInScope}, is what `telo check` and the kernel's
 * creation both ask.
 *
 * Browser-safe: no Node built-ins.
 */
import { bindingExistsAt } from "./context-eval.js";
import { CONTEXT_FROM_REFERRER, EVERY_ROOT } from "./context-from-referrer.js";
import { CONTEXT_WITHHELD, WITHHELD_BY, withheldReason } from "./context-withheld.js";
import type { CelEvalMode } from "./eval-mode.js";
import { KERNEL_ROOTS } from "./kernel-roots.js";

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema =>
  !!node && typeof node === "object" && !Array.isArray(node);

/** What one region says of the roots it does not declare. */
export interface UndeclaredRoots {
  /** Whether they are read from the placements (`"*"`); else they are withheld. */
  readonly inherits: boolean;
  /** The keys written, beside `"*"` where it is. */
  readonly node: Schema;
}

/** What `context` says of the roots it does not declare, or undefined where it
 *  says nothing — a malformed value, which the strict half reports, included. */
export function undeclaredRootsOf(context: unknown): UndeclaredRoots | undefined {
  const node = isSchema(context) ? context.additionalProperties : undefined;
  if (!isSchema(node) || withheldReason(node) === undefined) return undefined;
  const from = node[CONTEXT_FROM_REFERRER];
  if (from !== undefined && from !== EVERY_ROOT) return undefined;
  return { inherits: from === EVERY_ROOT, node };
}

/** What the regions in force at a site, outermost first, say of a root none of
 *  them declares: the innermost saying anything. */
export function undeclaredRootsAt(
  regions: ReadonlyArray<{ readonly schema: Schema | undefined }>,
): UndeclaredRoots | undefined {
  for (let i = regions.length - 1; i >= 0; i--) {
    const found = undeclaredRootsOf(regions[i]!.schema);
    if (found) return found;
  }
  return undefined;
}

/** `regions`, outermost first, without the ones a barrier hides: every region
 *  enclosing the innermost barrier. */
export function withinBarrier<T extends { readonly schema: Schema | undefined }>(regions: readonly T[]): readonly T[] {
  for (let i = regions.length - 1; i > 0; i--) {
    if (undeclaredRootsOf(regions[i]!.schema)?.inherits === false) return regions.slice(i);
  }
  return regions;
}

/** The roots no region binds as one: they never travel, at any mode. */
const NEVER_INHERITED: ReadonlySet<string> = new Set([
  "variables",
  "secrets",
  "needs",
  "resources",
  "ports",
  "module",
  "self",
  "steps",
  "clock",
]);

/** Whether `name` may be read from the placements at a site of `mode`: never a
 *  root of the kernel's, which `request` and `inputs` are too where the kernel
 *  evaluates nothing. */
export function inheritsRoot(name: string, mode: CelEvalMode | undefined): boolean {
  if (NEVER_INHERITED.has(name)) return false;
  return (mode !== "accessor" && mode !== "delegated") || !KERNEL_ROOTS.includes(name);
}

/** Whether the regions in force at a site evaluated when its resource is created
 *  hand on the roots its placement binds, yet not then. */
export function inheritsAfterCreation(regions: ReadonlyArray<{ readonly schema: Schema | undefined }>): boolean {
  const undeclared = undeclaredRootsAt(regions);
  return undeclared?.inherits === true && !bindingExistsAt(undeclared.node, "compile");
}

/** An undeclared root as it reads where no placement types it — `handedOn`,
 *  one the placements are read for at the site's mode. */
export function undeclaredRootWithheld(undeclared: UndeclaredRoots, handedOn: boolean): Schema {
  const by = !undeclared.inherits ? "barrier" : handedOn ? "placement" : "mode";
  return { [CONTEXT_WITHHELD]: withheldReason(undeclared.node), [WITHHELD_BY]: by };
}

/** The roots a chain at one site may start at, decided without its placements. */
export interface RootsInScope {
  /** The names the regions there bind at the site's mode. */
  readonly names: readonly string[];
  /** Whether any other root a placement may bind is accepted. */
  readonly inherits: boolean;
  /** The names a region declares for other modes alone: neither bound nor
   *  read from a placement. */
  readonly hidden: readonly string[];
}

/** The roots the regions in force at a site of `mode`, outermost first, admit:
 *  a region's binding for other modes only hides an outer name of the same
 *  spelling. */
export function rootsInScope(
  regions: ReadonlyArray<{ readonly schema: Schema | undefined }>,
  mode: "accessor" | "delegated",
): RootsInScope {
  const names = new Set<string>();
  const hidden = new Set<string>();
  for (const { schema } of regions) {
    if (!isSchema(schema?.properties)) continue;
    for (const [name, binding] of Object.entries(schema!.properties as Schema)) {
      const exists = bindingExistsAt(binding, mode);
      // Last declared, last listed.
      names.delete(name);
      (exists ? names : hidden).add(name);
      (exists ? hidden : names).delete(name);
    }
  }
  const undeclared = undeclaredRootsAt(regions);
  return {
    names: [...names],
    inherits: undeclared?.inherits === true && bindingExistsAt(undeclared.node, mode),
    hidden: [...hidden],
  };
}

/** Whether a chain at a site of `mode` may start at `name` — at a delegated one
 *  never at a root of the kernel's, whatever the regions name. */
export function admitsRoot(roots: RootsInScope, name: string, mode: "accessor" | "delegated"): boolean {
  if (mode === "delegated" && KERNEL_ROOTS.includes(name)) return false;
  return roots.names.includes(name) || (roots.inherits && !roots.hidden.includes(name) && inheritsRoot(name, mode));
}
