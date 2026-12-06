import { canonicalTypeSchemaId, type DataValidator, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { mergeAssets, type AssetFile, type SpecNode } from "./composite.js";
import { filledNode } from "./fill-marking.js";
import {
  deliveredMenu,
  deliveredTabs,
  nodeLists,
  placed,
  presented,
  withDestinations,
  withLinkButtons,
  type AuthoredNode,
  type AuthoredTab,
  type RootShapes,
} from "./node-resolution.js";
import { headerReads, type HeaderReads } from "./request-header-reads.js";
import { mutationCallsOf, placedMutationCall, withMutationCalls, type AnsweredCall } from "./mutation-calls.js";
import { isPane, paneAssets, paneInputs, type PaneInstance, type PaneRequest } from "./pane.js";
import { type QuerySpec } from "./query-controller.js";
import { queryOf } from "./query-node.js";
import { uiText } from "./spec-texts.js";

/** The node standing where one could not be produced. */
export function errorNode(code: string, message: string): SpecNode {
  return { type: "error", code, message, fill: false };
}

/** A node as written, after its expressions were evaluated for a request. */
export interface EvaluatedNode {
  type: string;
  when?: unknown;
  visible?: unknown;
  style?: unknown;
  children?: EvaluatedNode[];
  ref?: unknown;
  [key: string]: unknown;
}

/** Stands where a node already judged sits, so judging what holds it does not
 *  judge it again. */
const JUDGED: SpecNode = { type: "stack", children: [], press: null, fill: false };

/** Stands where a call's answer, already judged, sits inside a call. */
const JUDGED_ANSWER = {
  mutation: {
    id: "",
    schema: {},
    method: "POST",
    url: { path: { value: "/" }, pathParams: {}, queryParams: {} },
    consumed: [],
    invalidates: [],
    concurrency: "parallel",
    contentType: "application/json",
  },
  prompt: null,
  onSuccess: [],
  onFailure: [],
  failure: JUDGED,
};

type Invalid = (node: SpecNode, reason: string) => void;

/**
 * Produce one node for a request: a node whose `when` is false is left
 * out, a menu keeps the items whose own `when` holds — left out when none
 * does, and replaced whole when an item is not valid — a `tabs` node keeps the
 * tabs whose own `when` holds, each tab's children produced as a container's
 * are, and is left out when none does, a composite stands as the node it
 * provided at start — placed as `ui`
 * places it, the placement's style and `visible` over it — or is left out when
 * it provided none, a pane stands as the node it answered for this request,
 * placed the same way, or is left out when it answered none, a bound action of a list or a button carries the node
 * its action provided at start, and every node that is not a valid `Ui.SpecNode` once
 * evaluated is replaced — itself, not its container — by an error node.
 * `invalid` is told about each replacement.
 *
 * Each node is judged once: a container on its own fields, its children
 * standing as already judged; a composite's node was judged at start
 * ({@link judgedComposite}), so only what its placement adds is judged here.
 */
export function producedNode(
  node: EvaluatedNode,
  provided: (ref: unknown) => SpecNode | null | undefined,
  validator: DataValidator,
  invalid: Invalid,
  answered: (ref: unknown) => SpecNode | null | undefined = () => undefined,
  queried: (ref: unknown) => QuerySpec | undefined = () => undefined,
  called: (ref: unknown) => AnsweredCall | undefined = () => undefined,
): SpecNode | undefined {
  if (node.when === false) return undefined;
  const { when, ...rest } = node;
  if (node.type === "query") {
    const spec = queried(node.query);
    if (!spec) return refuse(rest as SpecNode, "its 'query' names nothing this application resolved", invalid);
    const produced: Record<string, unknown> = { ...rest, query: spec };
    const judged: Record<string, unknown> = { ...rest, query: spec };
    for (const list of nodeLists(node)) {
      const children = ((node[list] as EvaluatedNode[] | undefined) ?? [])
        .map((child) => producedNode(child, provided, validator, invalid, answered, queried, called))
        .filter((child): child is SpecNode => child !== undefined);
      produced[list] = children;
      judged[list] = children.map(() => JUDGED);
    }
    const reason = refusalOf(judged as SpecNode, validator);
    return reason === undefined ? (produced as SpecNode) : refuse(produced as SpecNode, reason, invalid);
  }
  if (node.type === "composite" || node.type === "pane") {
    const standing = node.type === "composite" ? provided(node.ref) : answered(node.ref);
    // One with nothing to show is left out, like a node switched off.
    if (standing === null) return undefined;
    if (!standing) return refuse(rest as SpecNode, "its 'ref' names nothing this application resolved", invalid);
    if (node.style == null && node.visible == null && node.fill !== true) return standing;
    const shell = placed(
      { ...JUDGED, ...(standing.style === undefined ? {} : { style: standing.style }), ...(standing.visible === undefined ? {} : { visible: standing.visible }), fill: standing.fill === true },
      node,
    );
    const reason = refusalOf(shell.type === "box" ? { ...shell, children: [JUDGED] } : shell, validator);
    return reason === undefined ? placed(standing, node) : refuse(rest as SpecNode, reason, invalid);
  }
  if (node.type === "menu") {
    // Its items are delivered by their own `when`, and judged with it.
    const menu = Array.isArray(node.items) ? deliveredMenu(rest) : rest;
    if (menu === undefined) return undefined;
    const reason = refusalOf(menu as SpecNode, validator);
    return reason === undefined ? (menu as SpecNode) : refuse(menu as SpecNode, reason, invalid);
  }
  if (node.type === "tabs" && Array.isArray(node.tabs)) {
    const tabs = deliveredTabs(node.tabs as AuthoredTab[])?.map((tab) =>
      Array.isArray(tab.children)
        ? {
            ...tab,
            children: (tab.children as EvaluatedNode[])
              .map((child) => producedNode(child, provided, validator, invalid, answered, queried, called))
              .filter((child): child is SpecNode => child !== undefined),
          }
        : tab,
    );
    if (tabs === undefined) return undefined;
    const produced = { ...rest, tabs } as SpecNode;
    const judged = tabs.map((tab) => (Array.isArray(tab.children) ? { ...tab, children: tab.children.map(() => JUDGED) } : tab));
    const reason = refusalOf({ ...rest, tabs: judged } as SpecNode, validator);
    return reason === undefined ? produced : refuse(produced, reason, invalid);
  }
  const entries = mutationCallsOf(rest as EvaluatedNode);
  if (entries.length > 0) {
    // A call's answer stands as what it provided at start, judged there; the
    // node is judged around it.
    const answers = entries.map((entry) => called(entry.call));
    if (answers.some((answer) => !answer)) {
      return refuse(rest as SpecNode, "a call names nothing this application resolved", invalid);
    }
    const judged = withMutationCalls(rest as EvaluatedNode, entries.map((entry) => placedMutationCall(entry as never, JUDGED_ANSWER)));
    const reason = refusalOf(judged as SpecNode, validator);
    if (reason !== undefined) return refuse(rest as SpecNode, reason, invalid);
    return withMutationCalls(rest as EvaluatedNode, entries.map((entry, index) => placedMutationCall(entry as never, answers[index]!))) as SpecNode;
  }
  const lists = nodeLists(node);
  if (lists.length === 0) {
    const reason = refusalOf(rest as SpecNode, validator);
    return reason === undefined ? (rest as SpecNode) : refuse(rest as SpecNode, reason, invalid);
  }
  const produced: Record<string, unknown> = { ...rest };
  const judged: Record<string, unknown> = { ...rest };
  for (const list of lists) {
    const children = ((node[list] as EvaluatedNode[] | undefined) ?? [])
      .map((child) => producedNode(child, provided, validator, invalid, answered, queried, called))
      .filter((child): child is SpecNode => child !== undefined);
    produced[list] = children;
    judged[list] = children.map(() => JUDGED);
  }
  const reason = refusalOf(judged as SpecNode, validator);
  return reason === undefined ? (produced as SpecNode) : refuse(produced as SpecNode, reason, invalid);
}

/** What a composite provided, judged once: itself when it is a valid
 *  `Ui.SpecNode`, the error node otherwise. */
export function judgedComposite(node: SpecNode, validator: DataValidator, invalid: Invalid): SpecNode {
  const reason = refusalOf(node, validator);
  if (reason === undefined) return node;
  invalid(node, reason);
  return errorNode("ERR_UI_NODE_INVALID", `A '${String(node.type)}' node a composite provides is not valid: ${reason}`);
}

/** Why a node is no valid `Ui.SpecNode`; nothing when it is one. */
function refusalOf(node: SpecNode, validator: DataValidator): string | undefined {
  try {
    validator.validate(node);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return undefined;
}

function refuse(node: SpecNode, reason: string, invalid: Invalid): SpecNode {
  invalid(node, reason);
  return errorNode(
    "ERR_UI_NODE_INVALID",
    `A '${String(node.type)}' node is not valid for this request: ${reason}`,
  );
}

interface Providing {
  provide(): Promise<{ node?: SpecNode; assets: AssetFile[] }>;
}

const provides = (candidate: unknown): candidate is Providing =>
  typeof (candidate as Providing | null)?.provide === "function";

/** Where a tree's resources are numbered: each composite and each
 *  call in `placed`, each pane in `panes`. */
interface Numbering {
  placed: unknown[];
  calls: { provide(): Promise<{ node: AnsweredCall; assets: AssetFile[] }> }[];
  panes: PaneInstance[];
  queries: QuerySpec[];
  query(ref: unknown, where: string): QuerySpec;
  composite(ref: unknown, where: string): Providing;
  pane(ref: unknown, where: string): PaneInstance;
}

/**
 * Nodes with each composite's `ref`, and each call's `call`,
 * replaced by its index in `placed`, and each pane's `ref` by its index in
 * `panes`, where the instance is appended. A tree's structure and references
 * are literal — only leaf values are evaluated per request — so the numbering
 * made once holds for every request, and no instance passes through
 * evaluation.
 */
function withCompositesNumbered(node: unknown, numbering: Numbering, where: string): unknown {
  if (Array.isArray(node)) return node.map((child, at) => withCompositesNumbered(child, numbering, `${where}[${at}]`));
  if (node === null || typeof node !== "object") return node;
  const { type, ref, tabs } = node as EvaluatedNode;
  if (type === "composite") return { ...node, ref: numbering.placed.push(numbering.composite(ref, where)) - 1 };
  if (type === "pane") return { ...node, ref: numbering.panes.push(numbering.pane(ref, where)) - 1 };
  if (type === "query") {
    const numbered: Record<string, unknown> = { ...node, query: numbering.queries.push(numbering.query((node as EvaluatedNode).query, where)) - 1 };
    for (const list of nodeLists(node as EvaluatedNode)) numbered[list] = withCompositesNumbered((node as EvaluatedNode)[list], numbering, `${where}.${list}`);
    return numbered;
  }
  if (type === "tabs" && Array.isArray(tabs)) {
    return {
      ...node,
      tabs: (tabs as AuthoredTab[]).map((tab, at) =>
        Array.isArray(tab.children) ? { ...tab, children: withCompositesNumbered(tab.children, numbering, `${where}.tabs[${at}].children`) } : tab,
      ),
    };
  }
  const lists = nodeLists(node as EvaluatedNode);
  if (lists.length > 0) {
    const numbered: Record<string, unknown> = { ...node };
    for (const list of lists) numbered[list] = withCompositesNumbered((node as EvaluatedNode)[list], numbering, `${where}.${list}`);
    return numbered;
  }
  const entries = mutationCallsOf(node as EvaluatedNode);
  if (entries.length === 0) return node;
  return withMutationCalls(
    node as EvaluatedNode,
    entries.map((entry) => (typeof (entry.call as { provide?: unknown } | undefined)?.provide === "function" ? { ...entry, call: numbering.calls.push(entry.call as never) - 1 } : entry)),
  );
}

/** The numbers of the panes a request delivers: those of an evaluated tree
 *  not under a node or a tab switched off. */
function deliveredPanes(node: EvaluatedNode, found: Set<number>): void {
  if (node.when === false) return;
  if (node.type === "pane") {
    found.add(node.ref as number);
    return;
  }
  if (node.type === "tabs" && Array.isArray(node.tabs)) {
    for (const tab of node.tabs as AuthoredTab[]) {
      if (tab.when !== false) for (const child of (tab.children ?? []) as EvaluatedNode[]) deliveredPanes(child, found);
    }
    return;
  }
  for (const list of nodeLists(node)) for (const child of (node[list] as EvaluatedNode[] | undefined) ?? []) deliveredPanes(child, found);
}

/**
 * Nodes written for a place delivered per request — a page's children, a
 * layout's region, a navigation bar's sides: prepared once, with what the
 * roots in scope say about the values they name, every destination they hold
 * and every composite they place resolved and judged, then evaluated for each request, every pane delivered
 * invoked with it, and produced ({@link producedNode}).
 */
export class RequestNodes {
  private constructor(
    private readonly ctx: ResourceContext,
    private readonly where: string,
    /** The nodes, every composite and pane numbered. */
    private readonly tree: unknown,
    /** What each numbered composite provided — `null` for nothing. */
    private readonly composites: (SpecNode | null)[],
    /** Each numbered pane. */
    private readonly panes: PaneInstance[],
    /** Each numbered query's spec. */
    private readonly queries: QuerySpec[],
    /** What each numbered call provided. */
    private readonly answers: AnsweredCall[],
    private readonly validator: DataValidator,
    /** Every file the composites and panes can name, each once. */
    readonly assets: AssetFile[],
    /** The request headers the nodes' expressions read; any, `*`, when they
     *  place a pane, which is handed the whole request. */
    readonly headerReads: HeaderReads,
  ) {}

  /** `where` names the nodes in what is logged and refused. */
  static async prepare(nodes: unknown, roots: RootShapes, ctx: ResourceContext, where: string): Promise<RequestNodes> {
    const reader = { ctx, owner: where };
    const buttons: AssetFile[][] = [];
    const authored: AuthoredNode[] = [];
    for (const [at, child] of (nodes as AuthoredNode[]).entries()) {
      const drawn = await withLinkButtons(await withDestinations(child, ctx, `${where}[${at}]`), ctx, `${where}[${at}]`);
      buttons.push(drawn.assets);
      authored.push(presented(drawn.node, roots, reader, `${where}[${at}]`));
    }
    const numbering: Numbering = {
      placed: [],
      calls: [],
      panes: [],
      queries: [],
      query: (ref, at) => queryOf(ref, ctx, `${where}${at}`),
      composite: (ref, at) => ctx.resolveRef(ref, provides, () => `'ref' of the composite node at ${where}${at}`, "Ui.Composite"),
      pane: (ref, at) => ctx.resolveRef(ref, isPane, () => `'ref' of the pane node at ${where}${at}`, "Ui.Pane"),
    };
    const tree = withCompositesNumbered(authored, numbering, "");
    const validator = ctx.createTypeValidator(canonicalTypeSchemaId("Ui", "SpecNode"));
    const composites: (SpecNode | null)[] = [];
    const assets: AssetFile[][] = [];
    for (const instance of numbering.placed) {
      const provided = await (instance as Providing).provide();
      assets.push(provided.assets);
      composites.push(
        provided.node === undefined
          ? null
          : // Judged here, once: a request places it as it stands.
            judgedComposite(filledNode(provided.node), validator, (invalid, reason) =>
              ctx.log.error("A composite provides a node that is not valid and is shown as an error", {
                code: "ERR_UI_NODE_INVALID",
                where,
                type: String(invalid.type),
                reason,
              }),
            ),
      );
    }
    const answers: AnsweredCall[] = [];
    for (const call of numbering.calls) {
      const answered = await call.provide();
      assets.push(answered.assets);
      answers.push(answered.node);
    }
    for (const pane of numbering.panes) assets.push(paneAssets(pane));
    const reads = numbering.panes.length > 0 ? "*" : headerReads(tree);
    return new RequestNodes(ctx, where, tree, composites, numbering.panes, numbering.queries, answers, validator, mergeAssets(...assets, ...buttons), reads);
  }

  /** The nodes for one request: evaluated over it, each pane it delivers
   *  invoked with it — with nothing when `request` is null, as where the nodes
   *  are resolved once — a node switched off left out, one not valid replaced
   *  by an error node and logged, and every node above a filling one marked to
   *  fill. `context` is the invocation the request is handled under. */
  async deliver(request: PaneRequest | null, context?: InvokeContext): Promise<SpecNode[]> {
    const evaluated = this.ctx.expandValue(this.tree, { request }) as EvaluatedNode[];
    const delivered = new Set<number>();
    for (const node of evaluated) deliveredPanes(node, delivered);
    const answers = new Map<number, SpecNode | null>();
    await Promise.all(
      [...delivered].map(async (at) => {
        const answer = await this.panes[at]!.invoke(paneInputs(request), context);
        answers.set(at, answer.node === undefined ? null : filledNode(answer.node));
      }),
    );
    const invalid = (node: SpecNode, reason: string) =>
      this.ctx.log.error("A node is not valid for this request and is shown as an error", {
        code: "ERR_UI_NODE_INVALID",
        where: this.where,
        type: String(node.type),
        reason,
      });
    return evaluated
      .map((node) =>
        producedNode(
          node,
          (ref) => this.composites[ref as number],
          this.validator,
          invalid,
          (ref) => answers.get(ref as number),
          (ref) => this.queries[ref as number],
          (ref) => this.answers[ref as number],
        ),
      )
      .filter((node): node is SpecNode => node !== undefined)
      .map(filledNode);
  }
}
