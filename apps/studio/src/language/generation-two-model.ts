import type {
  GraphNodeData,
  ModuleGraphData,
  TemplateGraphData,
  ViewModel,
} from "@telorun/editor-protocol";

/**
 * A kind's role as an engine of editor protocol generation 2, and a manifest
 * not yet migrated, spell it: `capability`, with the two roles since renamed.
 */
const RENAMED_ROLES: Readonly<Record<string, string>> = {
  "Telo.Invocable": "Telo.Operation",
  "Telo.Runnable": "Telo.Task",
};

export function roleOfCapability(capability: string): string {
  return RENAMED_ROLES[capability] ?? capability;
}

type Legacy<T> = T & { capability?: string; capabilities?: string[] };

function withRole<T extends { role?: string }>(held: T): T {
  const { capability, ...rest } = held as Legacy<T>;
  return capability === undefined ? held : ({ ...rest, role: roleOfCapability(capability) } as unknown as T);
}

function readNode(node: GraphNodeData): GraphNodeData {
  return {
    ...withRole(node),
    ports: node.ports.map((port) => {
      const { capabilities, ...rest } = port as Legacy<typeof port>;
      return capabilities === undefined ? port : { ...rest, roles: capabilities.map(roleOfCapability) };
    }),
  };
}

function readGraph(graph: ModuleGraphData): ModuleGraphData {
  return {
    ...graph,
    ...(graph.root ? { root: readNode(graph.root) } : {}),
    nodes: graph.nodes.map(readNode),
    kinds: graph.kinds.map(withRole),
  };
}

function readTemplate(template: TemplateGraphData): TemplateGraphData {
  return { ...withRole(template), graph: readGraph(template.graph) };
}

/** `model` as this editor reads it, whichever generation's engine served it. */
export function readViewModel(model: ViewModel): ViewModel {
  return {
    ...model,
    ...(model.moduleGraph ? { moduleGraph: readGraph(model.moduleGraph) } : {}),
    templates: Object.fromEntries(
      Object.entries(model.templates).map(([kind, template]) => [kind, readTemplate(template)]),
    ),
  };
}
