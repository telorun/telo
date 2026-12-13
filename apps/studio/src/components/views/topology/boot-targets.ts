import { type GraphNode, type GraphRow, type ModuleGraph } from "@telorun/analyzer";
import { isTaggedSentinel } from "@telorun/templating";
import { isRecord } from "../../../lib/utils";
import type { StructuredModel } from "../../../language/structured-model";
import type { Selection } from "../../../model";
import { resolveRef } from "../../../schema-utils";
import { kindAsWritten } from "./module-graph-view/drawer-groups";
import { entrySchemaFor } from "./module-graph-view/entry-schema";
import { jsonPointer } from "./module-graph-view/field-pointer";

/**
 * An Application's `targets:` list, as the editor reads and writes it.
 *
 * The canvas draws it as the Targets node. Every reader here takes the entries
 * from the manifest, and the resource an entry names is the one the module graph
 * resolved it to — never a second name lookup that could disagree with the
 * checker about which box a reference lands on.
 */

/** The Application field holding the boot sequence. */
export const BOOT_FIELD = "targets";

/** The Targets node's add button. */
export const ADD_TARGET_LABEL = "Add target";

/** What an empty Targets node says to do. */
export function targetsEmptyHint(subject: string): string {
  return `Nothing runs when ${subject} starts. Drag from this node to a resource, or press ${ADD_TARGET_LABEL}.`;
}

/** The three spellings of a boot entry: a bare `!ref`, a gated `{ ref, when }`,
 *  and an inline invoke step `{ name?, invoke, inputs?, when? }`. */
export type BootEntryForm = "ref" | "gated" | "step";

export interface BootEntry {
  /** Position in `targets:`, 0-based. */
  index: number;
  form: BootEntryForm;
  /** The reference as written — the started resource, or the step's `invoke:`. */
  target?: string;
  /** A step's own `name:`. */
  name?: string;
  /** The `when:` guard as written. */
  when?: string;
}

function referenceOf(value: unknown): string | undefined {
  if (isTaggedSentinel(value)) return value.engine === "ref" ? value.source : undefined;
  return typeof value === "string" ? value : undefined;
}

function guardOf(entry: Record<string, unknown>): string | undefined {
  const written = entry.when;
  if (typeof written === "string") return written;
  if (isTaggedSentinel(written)) return written.source;
  return undefined;
}

/** Every entry of `targets:`, in boot order. An entry that is none of the three
 *  shapes is still listed — as a gated entry naming nothing — so it can be
 *  removed from the same place it is seen. */
export function bootEntries(targets: unknown): BootEntry[] {
  if (!Array.isArray(targets)) return [];
  return targets.map((entry, index): BootEntry => {
    const bare = referenceOf(entry);
    if (bare !== undefined) return { index, form: "ref", target: bare };
    const record = isRecord(entry) ? entry : {};
    const when = guardOf(record);
    const target = referenceOf("invoke" in record ? record.invoke : record.ref);
    const name = typeof record.name === "string" ? record.name : undefined;
    return {
      index,
      form: "invoke" in record ? "step" : "gated",
      ...(target !== undefined ? { target } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(when !== undefined ? { when } : {}),
    };
  });
}

/** JSON Pointer to one entry, for the sequence edits that move or remove it. */
export function bootEntryPointer(index: number): string {
  return `/${BOOT_FIELD}/${index}`;
}

/** The resource name a reference ends in. The graph carries a resolved
 *  reference's name without the import alias it was written through. */
function referencedName(reference: string | undefined): string | undefined {
  return reference?.slice(reference.lastIndexOf(".") + 1);
}

/**
 * The module root's row for each entry, when the graph and the manifest agree
 * about what it names.
 *
 * The graph is analysed from a manifest that may be one edit behind the one the
 * entries were read from; a row whose reference differs from the entry's is
 * stale, and resolving through it would put a marker on the wrong box.
 */
export function bootRows(entries: readonly BootEntry[], graph: ModuleGraph): Map<number, GraphRow> {
  const out = new Map<number, GraphRow>();
  const rows = graph.root?.rows ?? [];
  for (const entry of entries) {
    const row = rows.find((r) => r.kind === "target" && r.index === entry.index);
    if (row && referencedName(row.target) === referencedName(entry.target)) {
      out.set(entry.index, row);
    }
  }
  return out;
}

/** The arguments form of a boot step at `pointer`, typed by what its target
 *  declares it takes — the contract `telo check` validates the call against —
 *  and chipped with that target's kind as written, none when unresolved. */
function stepArgumentsSelection(
  host: { kind: string; name: string },
  pointer: string,
  target: GraphNode | undefined,
  graph: ModuleGraph,
  structuredModel: StructuredModel | null,
): Selection {
  const targetKind = target ? (target.canonicalKind ?? target.kind) : undefined;
  return {
    resource: host,
    pointer,
    schema: (targetKind ? structuredModel?.inputTypeForKind(targetKind) : undefined) ?? {
      type: "object",
      additionalProperties: true,
    },
    calledKind: target ? kindAsWritten(graph, target) : null,
  };
}

/** The arguments form of an existing boot step. Undefined for an entry whose
 *  row writes no `inputs:`. */
export function bootStepArguments(
  host: { kind: string; name: string },
  row: GraphRow | undefined,
  graph: ModuleGraph,
  structuredModel: StructuredModel | null,
): Selection | undefined {
  if (!row?.inputs) return undefined;
  const target = row.targetNode ? graph.nodeById(row.targetNode) : undefined;
  return stepArgumentsSelection(host, jsonPointer(row.inputs), target, graph, structuredModel);
}

/** The arguments form of the boot step just appended at `index`, which the
 *  graph has no row for yet, calling `target`. */
export function newBootStepArguments(
  host: { kind: string; name: string },
  index: number,
  target: GraphNode | undefined,
  graph: ModuleGraph,
  structuredModel: StructuredModel | null,
): Selection {
  return stepArgumentsSelection(host, `${bootEntryPointer(index)}/inputs`, target, graph, structuredModel);
}

const STEP_ARGUMENTS_POINTER = new RegExp(`^/${BOOT_FIELD}/(\\d+)/inputs$`);

/** The node a boot step's arguments selection calls, when `selection` is one. */
export function bootStepArgumentsNode(
  selection: Selection | null | undefined,
  host: { kind: string; name: string },
  entries: readonly BootEntry[],
  graph: ModuleGraph,
): string | undefined {
  if (!selection || selection.resource.kind !== host.kind || selection.resource.name !== host.name) return undefined;
  const match = STEP_ARGUMENTS_POINTER.exec(selection.pointer);
  return match ? bootRows(entries, graph).get(Number(match[1]))?.targetNode : undefined;
}

/** The arguments form a click on a resource's boot marker opens: its first
 *  invoke step that writes arguments. Undefined when it is only started. */
export function firstInvokedStepArguments(
  markers: readonly BootMarker[] | undefined,
  host: { kind: string; name: string },
  entries: readonly BootEntry[],
  graph: ModuleGraph,
  structuredModel: StructuredModel | null,
): Selection | undefined {
  const rows = bootRows(entries, graph);
  for (const marker of markers ?? []) {
    if (marker.variant !== "invoked") continue;
    const selection = bootStepArguments(host, rows.get(marker.index), graph, structuredModel);
    if (selection) return selection;
  }
  return undefined;
}

/** One place a resource appears in the boot sequence. */
export interface BootMarker {
  /** The entry's index in `targets:`. */
  index: number;
  /** 1-based position in the boot order. */
  position: number;
  /** `started` for a bare or gated reference, which runs the resource;
   *  `invoked` for an inline invoke step, which calls it once with inputs. */
  variant: "started" | "invoked";
  /** An invoke step's own `name:`. */
  name?: string;
  /** The entry's guard, when it is conditional. */
  when?: string;
}

/** The markers each resource carries, by node id: one per entry that starts or
 *  invokes it, in boot order. */
export function bootMarkers(
  entries: readonly BootEntry[],
  graph: ModuleGraph,
): Map<string, BootMarker[]> {
  const rows = bootRows(entries, graph);
  const out = new Map<string, BootMarker[]>();
  for (const entry of entries) {
    const nodeId = rows.get(entry.index)?.targetNode;
    if (!nodeId) continue;
    out.set(nodeId, [
      ...(out.get(nodeId) ?? []),
      {
        index: entry.index,
        position: entry.index + 1,
        variant: entry.form === "step" ? "invoked" : "started",
        ...(entry.form === "step" && entry.name !== undefined ? { name: entry.name } : {}),
        ...(entry.when !== undefined ? { when: entry.when } : {}),
      },
    ]);
  }
  return out;
}

/** Is the module root an Application, whose `targets:` the canvas draws as a node? */
export function isTargetsRoot(graph: ModuleGraph): boolean {
  return !!graph.root?.rowArrays.some((array) => array.field === BOOT_FIELD && array.kind === "target");
}

/** What the `targets` field is called to a reader: its schema's own title. */
export function targetsTitle(moduleSchema: Record<string, unknown> | undefined): string {
  const properties = moduleSchema?.properties;
  const field = isRecord(properties) ? resolveRef(properties[BOOT_FIELD], moduleSchema) : undefined;
  return isRecord(field) && typeof field.title === "string" && field.title !== "" ? field.title : "Targets";
}

/**
 * What a click on a `targets:` entry opens: its own form (its name, `when:`,
 * timeout, retry) when it is gated or an invoke step, else the resource it
 * starts; an entry naming nothing opens its own form. An invoke step's
 * arguments are the row's own action ({@link bootStepArguments}), and what the
 * click opens only where the entry's own form cannot be typed.
 */
export function bootEntryOpening(
  host: { kind: string; name: string },
  row: GraphRow,
  entry: unknown,
  graph: ModuleGraph,
  structuredModel: StructuredModel | null,
  moduleSchema: Record<string, unknown> | undefined,
): { select: Selection } | { resource: GraphNode } | undefined {
  // An engine that predates the row's `variant` still gets an invoke step's form,
  // since the entry says what it is.
  const invoke = row.variant === "invoke" || (isRecord(entry) && "invoke" in entry);
  const schema = entrySchemaFor(moduleSchema, BOOT_FIELD, entry);
  const own = schema
    ? { select: { resource: host, pointer: bootEntryPointer(row.index), schema, document: moduleSchema } }
    : undefined;
  if (own && (invoke || row.predicate !== undefined)) return own;
  const args = invoke ? bootStepArguments(host, row, graph, structuredModel) : undefined;
  if (args) return { select: args };
  const target = row.targetNode ? graph.nodeById(row.targetNode) : undefined;
  if (target && !target.root) return { resource: target };
  return own;
}

/** `targets:` without the entries at `indexes`. */
export function withoutBootEntries(targets: unknown, indexes: readonly number[]): unknown[] {
  const drop = new Set(indexes);
  return (Array.isArray(targets) ? targets : []).filter((entry, index) => !drop.has(index));
}
