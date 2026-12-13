import type { GraphNode, GraphRowArray, ModuleGraph } from "@telorun/analyzer";
import { isRecord } from "../../../../lib/utils";
import type { Selection } from "../../../../model";
import { resolveRef } from "../../../../schema-utils";

/**
 * A Library's module root, drawn as its Exports node.
 *
 * Its lists are `exports.kinds`, `exports.resources` and `exports.browser`. The
 * first two hold plain names — never a `!ref` — bare for what the module
 * declares and `<Alias>.<Name>` for what is reached through an import; a browser
 * entry is an object keyed by its specifier.
 */

export const EXPORTS_FIELD = "exports";
export const EXPORT_KINDS = "exports.kinds";
export const EXPORT_RESOURCES = "exports.resources";
export const EXPORT_BROWSER = "exports.browser";

export type ExportNames = "kind" | "resource";

/**
 * What the entries of one export list name. The engine states it as `names`; an
 * engine that predates the member (a module edited against 0.144.0) states
 * nothing, so the field decides there.
 */
export function exportNames(array: GraphRowArray): ExportNames | undefined {
  if (array.kind !== "export") return undefined;
  if (array.names) return array.names;
  if (array.field === EXPORT_KINDS) return "kind";
  if (array.field === EXPORT_RESOURCES) return "resource";
  return undefined;
}

/** Does the module root hold export lists, so the canvas draws it as Exports? */
export function isExportsRoot(graph: ModuleGraph): boolean {
  return !!graph.root?.rowArrays.some((array) => array.kind === "export");
}

export interface ExportTitles {
  node: string;
  kinds: string;
  resources: string;
  browser: string;
}

function titleAt(schema: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  let node: unknown = schema;
  for (const key of keys) {
    const resolved = isRecord(node) ? resolveRef(node, schema) : undefined;
    const properties = isRecord(resolved) ? resolved.properties : undefined;
    node = isRecord(properties) ? properties[key] : undefined;
  }
  const resolved = isRecord(node) ? resolveRef(node, schema) : undefined;
  return isRecord(resolved) && typeof resolved.title === "string" && resolved.title !== ""
    ? resolved.title
    : undefined;
}

/** What each part of the exports is called to a reader: its schema's own title. */
export function exportTitles(moduleSchema: Record<string, unknown> | undefined): ExportTitles {
  return {
    node: titleAt(moduleSchema, [EXPORTS_FIELD]) ?? "Exports",
    kinds: titleAt(moduleSchema, [EXPORTS_FIELD, "kinds"]) ?? "Kinds",
    resources: titleAt(moduleSchema, [EXPORTS_FIELD, "resources"]) ?? "Resources",
    browser: titleAt(moduleSchema, [EXPORTS_FIELD, "browser"]) ?? "Browser entries",
  };
}

/** The title the list at `field` is drawn under. */
export function exportListTitle(titles: ExportTitles, field: string): string | undefined {
  return field === EXPORT_KINDS
    ? titles.kinds
    : field === EXPORT_RESOURCES
      ? titles.resources
      : field === EXPORT_BROWSER
        ? titles.browser
        : undefined;
}

export function exportsTooltip(subject: string): string {
  return `What modules importing ${subject} may use.`;
}

export function exportsEmptyHint(subject: string, titles: ExportTitles): string {
  return `Importers can use nothing from ${subject} yet. Drag from this node to a resource, or press Add resource or + beside ${titles.kinds}.`;
}

/** The name an export entry spells a resource with. */
export function exportName(node: GraphNode): string {
  return node.alias ? `${node.alias}.${node.name}` : node.name;
}

/** The names one export list holds, as written. */
function listed(root: GraphNode, field: string): string[] {
  return root.rows
    .filter((row) => row.array === field && row.name !== undefined)
    .map((row) => row.name!);
}

export const exportedResourceNames = (root: GraphNode): Set<string> =>
  new Set(listed(root, EXPORT_RESOURCES));

/** Names the resource list refuses, read off its schema's item (`not.enum`). */
export function reservedExportNames(moduleSchema: Record<string, unknown> | undefined): string[] {
  const exports = moduleSchema && isRecord(moduleSchema.properties) ? moduleSchema.properties[EXPORTS_FIELD] : undefined;
  const group = isRecord(exports) ? resolveRef(exports, moduleSchema) : undefined;
  const properties = isRecord(group) ? group.properties : undefined;
  const resources = isRecord(properties) ? resolveRef(properties.resources, moduleSchema) : undefined;
  const items = isRecord(resources) ? resolveRef(resources.items, moduleSchema) : undefined;
  const not = isRecord(items) && isRecord(items.not) ? items.not : undefined;
  return Array.isArray(not?.enum) ? not.enum.filter((name): name is string => typeof name === "string") : [];
}

/** Why `node` cannot be added to the resource list, or undefined when it can. */
export function exportRefusal(
  node: GraphNode,
  exported: ReadonlySet<string>,
  reserved: readonly string[],
): string | undefined {
  const name = exportName(node);
  if (node.root) return "The module itself is not a resource.";
  if (node.ownership === "inline" || node.ownership === "scoped" || node.ownership === "forwarded") {
    return `${node.name} is declared inside another resource, so it has no name of its own to export.`;
  }
  if (reserved.includes(name)) return `'${name}' cannot be exported.`;
  if (exported.has(name)) return `${name} is already exported.`;
  return undefined;
}

/** Every box that may still be exported, by the name its entry would carry. */
export function exportableNodes(
  graph: ModuleGraph,
  exported: ReadonlySet<string>,
  reserved: readonly string[],
): GraphNode[] {
  return graph.nodes.filter((node) => exportRefusal(node, exported, reserved) === undefined);
}

/** The module's own kinds no entry exports yet. */
export function unexportedKinds(graph: ModuleGraph): string[] {
  const root = graph.root;
  const taken = new Set(root ? listed(root, EXPORT_KINDS) : []);
  return graph.kinds
    .filter((kind) => kind.own && !taken.has(kind.name))
    .map((kind) => kind.name)
    .sort((a, b) => a.localeCompare(b));
}

/** The kind an `exports.kinds` entry names — an own kind, else an imported one
 *  by its bare name; never a built-in, which no entry exports. */
export function kindOfEntry(graph: ModuleGraph, entry: string): string | undefined {
  const own = graph.kinds.find((kind) => kind.own && kind.name === entry);
  if (own) return own.id;
  const dot = entry.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const name = entry.slice(dot + 1);
  return graph.kinds.find((kind) => !kind.own && !kind.builtin && kind.name === name)?.id;
}

/**
 * One browser entry, opened in the YAML pane: its schema holds titles and
 * descriptions and no types, so a form would draw nothing to edit.
 */
export function browserEntrySelection(
  host: { kind: string; name: string },
  index: number,
  moduleSchema: Record<string, unknown> | undefined,
): Selection {
  return {
    resource: host,
    pointer: `/${EXPORTS_FIELD}/browser/${index}`,
    schema: { type: "object", additionalProperties: true },
    ...(moduleSchema ? { document: moduleSchema } : {}),
    yaml: true,
  };
}
