import { isOrderedRow, type GraphNode } from "@telorun/analyzer";
import type { RefResolver } from "../../../resource-schema-form/ref-candidates";
import type { WriteMember } from "../ref-write";
import { readConcretePath } from "../../../../lib/concrete-path";
import { appendPorts } from "./collapsible";
import { exportNames } from "./exports-node";
import { appendHandleId, bodyHandleId } from "./graph-nodes";
import { isReferenceable, spellingFor, type DispatchSpelling, type WireSite } from "./wire";

/**
 * Where a NEW entry of an ordered list is written, and what may be written there.
 *
 * The list's own handle, or a root list node's whole body, is the drag source, since an entry that does not exist
 * has no row to start from. Its spellings are the sites the engine states for
 * the list — each port's `addPath`, then its `addAlternatives` (a boot target's
 * invoke step) — with what each is written with, tried in that order, so a
 * dropped resource lands in the first one that accepts it. Studio composes no
 * site from a schema.
 */
export interface AppendContext {
  /** The box's fields as written now: the array's length is where the entry lands. */
  fields: Record<string, unknown> | undefined;
}

/** The step lists nested in a step (`steps[0].then`), written or not: each is appended to at the site the engine states for it. */
export function nestedStepArrays(node: GraphNode): string[] {
  const lists = new Set<string>();
  for (const row of node.rows) {
    if (row.parent && isOrderedRow(row)) lists.add(row.array);
    for (const branch of row.branches ?? []) lists.add(branch.path);
  }
  return [...lists].filter((list) =>
    node.rowArrays.some((declared) => declared.kind === "step" && list.startsWith(`${declared.field}[`)),
  );
}

export function appendSite(node: GraphNode, array: string, context: AppendContext): WireSite | null {
  const declared =
    node.rowArrays.find((candidate) => candidate.field === array) ??
    (nestedStepArrays(node).includes(array) ? { field: array, kind: "step" as const } : undefined);
  if (!declared || !context.fields) return null;
  const existing = readConcretePath(context.fields, array);
  const at = `${array}[${Array.isArray(existing) ? existing.length : 0}]`;
  if (declared.kind === "export") {
    // A set has no order to append into. A list of instance names takes any
    // resource, written as its name; kinds and browser entries are added elsewhere.
    return exportNames(declared) === "resource"
      ? { source: node, anchor: at, spellings: [{ concretePath: at, refs: [] }], appends: true, plain: true }
      : null;
  }
  const spellings: DispatchSpelling[] = [];
  const add = (
    path: string,
    refs: string[],
    members: readonly WriteMember[] | undefined,
    acceptsInline: boolean | undefined,
  ): void => {
    // The engine's index is where the list ended when it read the module; the
    // entry lands where it ends now.
    const concretePath = rebased(path, array, at);
    if (concretePath === undefined || spellings.some((spelling) => spelling.concretePath === concretePath)) return;
    const written = members?.flatMap((member) => {
      const memberPath = rebased(member.path, array, at);
      return memberPath === undefined ? [] : [{ path: memberPath, value: member.value }];
    });
    spellings.push({
      concretePath,
      refs,
      ...(written && written.length > 0 ? { members: written } : {}),
      ...(acceptsInline !== undefined ? { acceptsInline } : {}),
    });
  };

  for (const port of appendPorts(node, array)) {
    if (port.addPath !== undefined) add(port.addPath, port.refs, port.addMembers, port.acceptsInline);
    for (const alternative of port.addAlternatives ?? []) add(alternative.path, alternative.refs, alternative.members, undefined);
  }
  return spellings.length > 0 ? { source: node, anchor: at, spellings, appends: true } : null;
}

/** `path`, an entry of `array` or a place inside one, moved onto the entry `at`. */
function rebased(path: string, array: string, at: string): string | undefined {
  if (!path.startsWith(`${array}[`)) return undefined;
  const index = /^\[\d+\]/.exec(path.slice(array.length));
  return index ? `${at}${path.slice(array.length + index[0].length)}` : undefined;
}

/** The site a list header's handle designates. */
export function appendSiteOfHandle(
  node: GraphNode,
  handle: string | null | undefined,
  context: AppendContext,
): WireSite | null {
  if (!handle) return null;
  const declared = node.rowArrays.find(
    (candidate) =>
      appendHandleId(candidate.field) === handle || bodyHandleId(candidate.field) === handle,
  );
  return declared ? appendSite(node, declared.field, context) : null;
}

/** The list a drag from a root list node's body appends to: its first list that
 *  takes an appended entry (a Library's Resources; Kinds and Browser take none). */
export function bodyAppendArray(node: GraphNode, context: AppendContext): string | undefined {
  return node.rowArrays.find((candidate) => appendSite(node, candidate.field, context) !== null)
    ?.field;
}

/** The list index an appended entry lands at, read off the path it is written to. */
export function appendedIndex(concretePath: string): number | undefined {
  const match = /^[^[]+\[(\d+)\]/.exec(concretePath);
  return match ? Number(match[1]) : undefined;
}

/**
 * What the context-menu toggle on a box does: take it out of the list that
 * names it, or add it where the list's grammar accepts it.
 */
export function targetsToggleAction(
  node: GraphNode,
  site: WireSite | null,
  resolver: RefResolver,
  named: boolean,
): "add" | "remove" | undefined {
  if (named) return "remove";
  // A module resource drawn on a template body is read-only there.
  if (!site || !isReferenceable(node) || node.ownership === "enclosing") return undefined;
  return spellingFor(site, node, resolver) ? "add" : undefined;
}
