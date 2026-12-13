import type { GraphEdge, GraphRow, ModuleGraph } from "@telorun/analyzer";
import { isRecord } from "../../../../lib/utils";
import { resolveRef } from "../../../../schema-utils";
import { isTargetsRoot } from "../boot-targets";
import { isExportsRoot } from "./exports-node";

/**
 * The module root is drawn as its list's node, or not at all.
 *
 * It is not a resource: what it carries is the module's own declarations, which
 * the side panel and the module bar list. What the canvas has a place for is the
 * one list that says where work starts or what the module hands out — on an
 * Application, `targets:`, drawn as the Targets node; on a Library its
 * `exports`, drawn as the Exports node; on a template body, the definition's
 * `targets:` (a Service or Runnable) or its `invoke:` / `provide:` slot. The
 * node shows its own rows and nothing else, and an edge leaves it only from one
 * of them: the root's other slots (logging, tracing, …) are not its list.
 *
 * Only a canvas that asks for the root draws it.
 */
export function isRootDrawn(graph: ModuleGraph | null, requested: boolean): boolean {
  return (
    requested && !!graph && (isTargetsRoot(graph) || isExportsRoot(graph) || !!dispatchRow(graph))
  );
}

/** A template body's root standing for its one dispatch slot: a single row
 *  naming the field (`invoke`, `provide`) and the entry it holds. */
export function dispatchRow(graph: ModuleGraph): GraphRow | undefined {
  return graph.root?.rows.find((row) => row.kind === "reference" && !row.parent && !!row.dispatch);
}

/** What a dispatch slot is called to a reader: its field's title in the root's
 *  schema — written beside the field's `$ref` or at its target — else the field. */
export function dispatchTitle(rootSchema: Record<string, unknown> | undefined, field: string): string {
  const properties = rootSchema?.properties;
  const written = isRecord(properties) ? properties[field] : undefined;
  for (const slot of [written, resolveRef(written, rootSchema)]) {
    if (isRecord(slot) && typeof slot.title === "string" && slot.title !== "") return slot.title;
  }
  return field;
}

/** An edge leaving the root is drawn only from a row of its list, and only
 *  while the root is drawn. */
export function leavesModuleRoot(graph: ModuleGraph, edge: GraphEdge, drawn: boolean): boolean {
  const root = graph.root;
  if (!root || edge.from !== root.id) return false;
  return !drawn || !root.rows.some((row) => row.id === edge.row);
}

/** `ids` without the module root, unless it is drawn. */
export function withoutModuleRoot(
  graph: ModuleGraph,
  ids: ReadonlySet<string>,
  drawn: boolean,
): Set<string> {
  return new Set([...ids].filter((id) => drawn || id !== graph.root?.id));
}
