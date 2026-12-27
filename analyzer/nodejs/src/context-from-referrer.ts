/**
 * `x-telo-context-from-referrer: "<binding>[/<member>…]"` — a node of a
 * referent kind's `x-telo-context`, a binding or a member beneath one, typed by
 * whoever references the resource: at each slot that references it, the node
 * the path names in the scope in force there, read at the site's own eval
 * mode. A field kind's `values` is its form's record, a route's
 * `request.principal` the principal its mounts type, though neither kind knows
 * its referrer.
 *
 * Each referrer's type REPLACES the node's own keywords; with no referrer, or
 * where a referrer's scope lacks the path at that mode, the node keeps them.
 * `"*"`, on the `additionalProperties` of an `x-telo-context` and nowhere else,
 * reads every root nothing at the site binds that way; its reader is
 * `context-undeclared-roots.ts`.
 *
 * This file is the one reader of a named value and its strict half; the typing is
 * the scope rule's (`CelScopeResolver.siteVariants`), since it needs each
 * referrer's scope at its slot.
 *
 * Browser-safe: no Node built-ins.
 */
import { READS_SLOT_SCOPES, type ReadReporter } from "./read-place.js";

export const CONTEXT_FROM_REFERRER = "x-telo-context-from-referrer";

/** The value naming every root the regions of a site do not declare. */
export const EVERY_ROOT = "*";

const PATH = /^[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z_][A-Za-z0-9_]*)*$/;

/** The path through the referrer's scope `node` is typed from — the binding,
 *  then each member beneath it — or undefined. */
export function readFromReferrer(node: unknown): readonly string[] | undefined {
  if (!node || typeof node !== "object") return undefined;
  const value = (node as Record<string, unknown>)[CONTEXT_FROM_REFERRER];
  return typeof value === "string" && PATH.test(value) ? value.split("/") : undefined;
}

/** The keywords a node typed from its referrers declares itself — what it is
 *  where no referrer types it. */
export function fromReferrerOwnKeywords(node: Record<string, any>): Record<string, any> {
  const { [CONTEXT_FROM_REFERRER]: _referrer, ...own } = node;
  return own;
}

/** The other annotations that type a context node — one node is typed one way. */
export const TYPING_ANNOTATIONS = [
  "x-telo-context-from",
  "x-telo-context-from-root",
  "x-telo-context-from-ref-kind",
  "x-telo-context-ref-from",
  "x-telo-context-element-from",
  "x-telo-context-element-from-item",
  "x-telo-context-collection-from",
  "x-telo-context-parameters-from",
  "x-telo-context-from-path-template",
] as const;

export type FromReferrerProblem =
  | { readonly code: "SCHEMA_VIOLATION"; readonly message: string }
  | { readonly code: "CONTEXT_FROM_REFERRER_INVALID"; readonly message: string };

/**
 * Why the annotation on `node` is malformed or misplaced, or undefined. `where`
 * names it as the diagnostic does; `place` says whether the node is a binding —
 * a property of an `x-telo-context` — or a member reached from one through
 * `properties`, the `additionalProperties` of an `x-telo-context` itself, or
 * neither; `withheld` whether it says why a root no placement binds is refused.
 */
export function fromReferrerProblem(
  node: Record<string, unknown>,
  where: string,
  place: "binding" | "undeclared" | undefined,
  withheld: boolean,
): FromReferrerProblem | undefined {
  const value = node[CONTEXT_FROM_REFERRER];
  if (value === EVERY_ROOT) return everyRootProblem(node, where, place, withheld);
  if (typeof value !== "string" || !PATH.test(value)) {
    return {
      code: "SCHEMA_VIOLATION",
      message:
        `'${where}' names what a referrer's scope types this node from — a binding, then each member ` +
        `beneath it, joined by '/' ('values', 'request/principal') — or, on the 'additionalProperties' of an ` +
        `'x-telo-context', '*'.`,
    };
  }
  if (place !== "binding") {
    return {
      code: "CONTEXT_FROM_REFERRER_INVALID",
      message:
        `'${where}' is read only on a binding — a property of an 'x-telo-context' — or a member beneath ` +
        `one, so here it types nothing.`,
    };
  }
  return besideProblem(node, where, "the binding from its referrer");
}

function everyRootProblem(
  node: Record<string, unknown>,
  where: string,
  place: "binding" | "undeclared" | undefined,
  withheld: boolean,
): FromReferrerProblem | undefined {
  if (place !== "undeclared") {
    return {
      code: "CONTEXT_FROM_REFERRER_INVALID",
      message:
        `'${where}: "*"' is read only on the 'additionalProperties' of an 'x-telo-context', where it names every ` +
        `root the regions there do not declare; a binding or a member names one path.`,
    };
  }
  if (!withheld) {
    return {
      code: "CONTEXT_FROM_REFERRER_INVALID",
      message:
        `'${where}: "*"' reads a root from where the resource is placed, and nothing says why one no placement binds ` +
        `is refused; write 'x-telo-context-withheld' with the reason beside it.`,
    };
  }
  return besideProblem(node, where, "every undeclared root from the resource's placements");
}

function besideProblem(node: Record<string, unknown>, where: string, what: string): FromReferrerProblem | undefined {
  const beside = TYPING_ANNOTATIONS.find((key) => key in node);
  return beside === undefined
    ? undefined
    : {
        code: "CONTEXT_FROM_REFERRER_INVALID",
        message: `'${where}' types ${what}, and '${beside}' beside it types it too; keep one.`,
      };
}

/** What `x-telo-context-from-referrer` reads, `"*"` included: every declaration
 *  referencing the resource, whose scope at each referencing slot types the
 *  binding, or every root the resource inherits. */
export const fromReferrerReads: ReadReporter = () => [{ kind: "referrers", reads: READS_SLOT_SCOPES }];
