// Read by the server for the documents it delivers and by the browser for what a fragment answers, so it imports neither side.

/** A node of a produced page. */
export type SpecNode = { type: string } & Record<string, any>;

const errorNode = (code: string, message: string): SpecNode => ({ type: "error", code, message, fill: false });

export interface Hosted {
  /** The component ABIs this renderer implements. */
  abis: string[];
  /** The listing layout contracts it hosts a layout component of. */
  layoutAbis: string[];
  /** The bare specifiers the page's import map supplies. */
  specifiers: string[];
}

/**
 * Replace every component this renderer cannot host with an error node, in
 * place: one written against another ABI, or importing a specifier the page
 * does not supply — and a listing whose layout, or compact layout, is such a
 * component of the layout contract. Everything around it is kept, so the rest
 * of the page renders. `report` is told about each one.
 */
export function withUnhostedComponentsReplaced(
  node: SpecNode,
  hosted: Hosted,
  report: (error: SpecNode, node: SpecNode) => void,
  /** How a node below `node` is visited; this walk, unless a caller remembers. */
  child?: (node: SpecNode) => SpecNode,
): SpecNode {
  const down = (below: SpecNode): SpecNode => (child ?? visit)(below);
  /** A call or a form's write with its answer trees visited: a success's, where one is drawn, and a failure's. */
  const answers = (call: Record<string, any>): Record<string, any> => ({
    ...call,
    ...(call.result !== undefined ? { result: down(call.result) } : {}),
    failure: down(call.failure),
  });
  const visit = (current: SpecNode): SpecNode => {
    if (current.type === "component") {
      const refused = refusal(current, hosted.abis, hosted.specifiers);
      if (!refused) return current;
      report(refused, current);
      return refused;
    }
    const next: SpecNode = { ...current };
    if (Array.isArray(current.children)) next.children = current.children.map(down);
    if (current.type === "grid") {
      next.cells = current.cells.map((cell: Record<string, any>) => ({ ...cell, content: down(cell.content) }));
    }
    if (current.type === "tabs") {
      next.tabs = current.tabs.map((tab: Record<string, any>) => ({ ...tab, children: tab.children.map(down) }));
    }
    if (current.type === "filters") next.content = down(current.content);
    if (current.type === "query") {
      next.content = current.content.map(down);
      next.loading = current.loading.map(down);
      next.failure = current.failure.map(down);
    }
    if (current.type === "form") {
      next.onSubmit = current.onSubmit && answers(current.onSubmit);
      next.autosave = current.autosave && answers(current.autosave);
    }
    if (current.type === "listing") {
      for (const spec of [current.layout, current.compact]) {
        if (spec?.type !== "component") continue;
        const refused = refusal(spec, hosted.layoutAbis, hosted.specifiers, true);
        if (!refused) continue;
        report(refused, current);
        return refused;
      }
      next.empty = down(current.empty);
      // A layout's per-record content, and each component a table column draws in place of a value.
      const layout = (spec: Record<string, any>) => ({
        ...spec,
        ...(spec.move != null ? { move: answers(spec.move) } : {}),
        ...(spec.content !== undefined ? { content: down(spec.content) } : {}),
        ...(Array.isArray(spec.columns)
          ? { columns: spec.columns.map((column: Record<string, any>) => (column.cell ? { ...column, cell: down(column.cell) } : column)) }
          : {}),
      });
      next.layout = layout(current.layout);
      if (current.compact !== undefined) next.compact = layout(current.compact);
    }
    if (current.type === "list") next.columns = current.columns.map((column: Record<string, any>) => ({ ...column, content: down(column.content) }));
    // A call's answer trees, wherever it is held: a row's, a button's, a markdown annotation's.
    if (Array.isArray(current.rowActions)) next.rowActions = current.rowActions.map(answers);
    if (current.type === "button") next.action = answers(current.action);
    if (current.type === "markdown" && current.annotations !== undefined) {
      next.annotations = { ...current.annotations, action: answers(current.annotations.action) };
    }
    return next;
  };
  return visit(node);
}

/**
 * Nodes as this renderer hosts them, every component it cannot host replaced
 * ({@link withUnhostedComponentsReplaced}). A composite's node is delivered as
 * the same object to every request, so each node is judged once and what it
 * became is remembered; `report` hears of each replacement once.
 */
export class HostedNodes<Context = unknown> {
  private readonly held = new WeakMap<SpecNode, SpecNode>();

  constructor(
    private readonly hosted: Hosted,
    private readonly report: (error: SpecNode, node: SpecNode, context?: Context) => void,
    /** Whether the nodes come from elsewhere and no schema has judged them: a value that is no node, or a node whose members cannot be walked, is then replaced too. */
    private readonly unjudged = false,
  ) {}

  /** `context` is the caller's own, handed to a report made while hosting `node`. */
  node(node: SpecNode, context?: Context): SpecNode {
    if (this.unjudged && (node === null || typeof node !== "object" || typeof node.type !== "string")) {
      return errorNode("ERR_UI_NODE_INVALID", "A value stands here that is no node.");
    }
    const known = this.held.get(node);
    if (known) return known;
    const hosted = this.replaced(node, context);
    this.held.set(node, hosted);
    return hosted;
  }

  private replaced(node: SpecNode, context: Context | undefined): SpecNode {
    try {
      return withUnhostedComponentsReplaced(
        node,
        this.hosted,
        (error, refused) => this.report(error, refused, context),
        (child) => this.node(child, context),
      );
    } catch (error) {
      if (!this.unjudged) throw error;
      return errorNode("ERR_UI_NODE_INVALID", `A '${node.type}' node is malformed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** Why a component — a node, or a listing's layout — cannot be hosted under `abis` with `specifiers` supplied. */
function refusal(component: SpecNode, abis: string[], specifiers: string[], layout = false): SpecNode | undefined {
  if (!abis.includes(component.abi)) {
    return errorNode(
      "ERR_UI_COMPONENT_ABI_UNSUPPORTED",
      `The component '${component.export}' is built for ${component.abi === undefined ? "no declared ABI" : `ABI '${component.abi}'`}; this application hosts ${abis.map((abi) => `'${abi}'`).join(", ")}${layout ? " for a listing layout" : ""}.`,
    );
  }
  const unsupplied = (component.external as string[]).filter((name) => !specifiers.includes(name));
  if (unsupplied.length > 0) {
    return errorNode(
      "ERR_UI_COMPONENT_IMPORT_UNSUPPLIED",
      `The component '${component.export}' imports ${unsupplied.map((name) => `'${name}'`).join(", ")}, which this application does not supply. It supplies ${specifiers.map((name) => `'${name}'`).join(", ")}; anything else must be bundled into the component.`,
    );
  }
  return undefined;
}
