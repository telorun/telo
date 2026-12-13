import type { GraphNode, GraphRow, ModuleGraph } from "@telorun/analyzer";
import type { StructuredModel } from "../../../../language/structured-model";
import type { Selection } from "../../../../model";
import { jsonPointer } from "./field-pointer";

/**
 * The detail-panel selection for a call's argument map, typed by what the
 * target declares it takes. It pins no eval mode: the panel asks the analyzer
 * at the pointer, so a site that is not CEL (a stored rule) or is delegated
 * (a renderer's inputs) is not forced to per-call.
 */
export function rowInputsSelection(
  node: GraphNode,
  row: GraphRow,
  graph: ModuleGraph | null | undefined,
  structuredModel: StructuredModel | null | undefined,
): Selection | undefined {
  if (!row.inputs) return undefined;
  const target = row.targetNode ? graph?.nodeById(row.targetNode) : undefined;
  const targetKind = target ? (target.canonicalKind ?? target.kind) : undefined;
  return {
    resource: { kind: node.kind, name: node.name },
    pointer: jsonPointer(row.inputs),
    schema:
      (targetKind ? structuredModel?.inputTypeForKind(targetKind) : undefined) ??
      ({ type: "object", additionalProperties: true } as Record<string, unknown>),
  };
}
