import { canonicalTypeSchemaId, RuntimeError, type ResourceContext, type TextRecord } from "@telorun/sdk";
import { buttonSpec, providedButton } from "./button-display.js";
import { destinationAt } from "./destination.js";
import {
  isComposite,
  mergeAssets,
  mergeStyles,
  type AssetFile,
  type Provided,
  type SpecNode,
  type Style,
} from "./composite.js";
import { columnHeader, itemsOf, mergedSchema, presentation, schemaAt, shapeLabels, type Shape, type ShapeReader } from "./model-schema.js";
import { chainOf, isChain, type Binding, type Chain, type PathBinding } from "./row-binding.js";
import {
  mutationCallPlaces,
  mutationCallsOf,
  pendingMutationCall,
  providedMutationCalls,
  withMutationCalls,
  type MutationCallConfig,
  type PendingMutationCall,
} from "./mutation-calls.js";
import { answerAtCreation, isPane, paneAssets } from "./pane.js";
import { isPressable, pressSpec, type PressConfig } from "./press.js";
import { QUERY_LISTS, queryInstanceOf, queryListOf, queryListRoots } from "./query-node.js";
import { sourceKeys } from "./source-keys.js";

/** A `Ui.Node` as its author wrote it, references already live. */
export interface AuthoredNode {
  type: string;
  when?: boolean;
  visible?: Binding | null;
  style?: Style;
  children?: AuthoredNode[];
  ref?: unknown;
  [key: string]: unknown;
}

/** One tab of a `tabs` node as written, or as evaluated for a request. */
export interface AuthoredTab {
  text?: unknown;
  children?: AuthoredNode[];
  when?: unknown;
  [key: string]: unknown;
}

/** What each root a tree may read is declared as, by name — what presents the
 *  values its `value` and `list` nodes name. */
export type RootShapes = Readonly<Record<string, Shape | undefined>>;

export const NO_ROOTS: RootShapes = {};

/** The lists of child nodes a node holds, by member: a container's
 *  `children`, a bar's three regions. */
export function nodeLists(node: { type: string; [key: string]: unknown }): string[] {
  if (node.type === "bar") return ["start", "center", "end"];
  if (node.type === "query") return [...QUERY_LISTS];
  return Array.isArray(node.children) ? ["children"] : [];
}

/**
 * Turn an authored node into the node a renderer receives: a node whose
 * `when:` is false is left out, a menu keeps only the items delivered (see
 * {@link deliveredMenu}) and a `tabs` node only the tabs (see
 * {@link deliveredTabs}), a composite is replaced by what it provides, a pane
 * by what it answers with no request ({@link answerAtCreation}) and the files
 * its reading names, containers resolve their children in order and their press, and a `value` or `list` node
 * carries what its roots say about the values it names, and every action a
 * `list`, `button` or `markdown` node runs is provided. `undefined` means the
 * node is omitted — switched off, or a composite that provided none.
 */
export async function resolveNode(
  node: AuthoredNode,
  ctx: ResourceContext,
  where: string,
  roots: RootShapes = NO_ROOTS,
): Promise<Provided | undefined> {
  if (node.when === false) return undefined;
  const reader: ShapeReader = { ctx, owner: where };
  if (node.type === "composite") {
    const composite = ctx.resolveRef(
      node.ref,
      isComposite,
      () => `'ref' of the composite node at ${where}`,
      "Ui.Composite",
    );
    const provided = await composite.invoke({});
    // A composite with nothing to show is left out, like a node switched off.
    if (!provided.node) return undefined;
    return { node: placed(provided.node, node), assets: provided.assets };
  }
  if (node.type === "query") {
    const queried = queryInstanceOf(node.query, ctx, where);
    const spec = queried.spec();
    const queryAssets: AssetFile[][] = [];
    const resolvedLists: Record<string, SpecNode[]> = {};
    for (const list of QUERY_LISTS) {
      const listRoots = queryListRoots(spec, list, roots, reader, queried.formShape());
      const children: SpecNode[] = [];
      for (const [index, child] of queryListOf(node, list).entries()) {
        const resolved = await resolveNode(child, ctx, `${where}.${list}[${index}]`, listRoots);
        if (!resolved?.node) continue;
        children.push(resolved.node);
        queryAssets.push(resolved.assets);
      }
      resolvedLists[list] = children;
    }
    const { when, ...own } = withoutAbsent(node);
    return { node: { ...own, query: spec, ...resolvedLists, fill: node.fill === true } as SpecNode, assets: mergeAssets(...queryAssets) };
  }
  if (node.type === "pane") {
    const pane = ctx.resolveRef(node.ref, isPane, () => `'ref' of the pane node at ${where}`, "Ui.Pane");
    const answer = await answerAtCreation(pane);
    // A pane with nothing to show is left out, like a node switched off.
    if (!answer.node) return undefined;
    return { node: placed(answer.node, node), assets: paneAssets(pane) };
  }
  if (node.type === "tabs" && Array.isArray(node.tabs)) {
    const tabs: AuthoredTab[] = [];
    const assets: AssetFile[][] = [];
    for (const [index, tab] of keyedTabs(node.tabs as AuthoredTab[]).entries()) {
      if (tab.when === false) continue;
      const children: SpecNode[] = [];
      for (const [at, child] of (tab.children ?? []).entries()) {
        const resolved = await resolveNode(child, ctx, `${where}.tabs[${index}].children[${at}]`, roots);
        if (!resolved?.node) continue;
        children.push(resolved.node);
        assets.push(resolved.assets);
      }
      tabs.push({ ...tab, children: children as AuthoredNode[] });
    }
    const delivered = deliveredTabs(tabs);
    if (delivered === undefined) return undefined;
    const { when, ...own } = withoutAbsent(node);
    return { node: { ...own, tabs: delivered, size: node.size ?? null, fill: node.fill === true } as SpecNode, assets: mergeAssets(...assets) };
  }
  const lists = nodeLists(node);
  if (lists.length === 0) {
    const drawn = await withLinkButtons(await withDestinations(node, ctx, where), ctx, where);
    const { when, ...leaf } = presented(drawn.node, roots, reader, where);
    if (leaf.type === "menu") {
      const menu = deliveredMenu(leaf);
      return menu && { node: menu as SpecNode, assets: [] };
    }
    const pending = mutationCallsOf(leaf) as unknown as PendingMutationCall[];
    if (pending.length === 0) return { node: leaf as SpecNode, assets: drawn.assets };
    const { entries, assets } = await providedMutationCalls(pending);
    return { node: withMutationCalls(leaf, entries) as SpecNode, assets: mergeAssets(drawn.assets, ...assets) };
  }
  const assets: AssetFile[][] = [];
  const { when, ...container } = withoutAbsent(node);
  for (const list of lists) {
    const children: SpecNode[] = [];
    for (const [index, child] of ((node[list] as AuthoredNode[] | undefined) ?? []).entries()) {
      const resolved = await resolveNode(child, ctx, `${where}.${list}[${index}]`, roots);
      if (!resolved?.node) continue;
      children.push(resolved.node);
      assets.push(resolved.assets);
    }
    container[list] = children;
  }
  if (isPressable(node.type)) container.press = await pressSpec(node.press as PressConfig | null | undefined, ctx, `the ${node.type} node at ${where}`);
  return { node: { ...container, fill: node.fill === true } as SpecNode, assets: mergeAssets(...assets) };
}

/**
 * What a composite provided, where a node places it: the placement's style
 * joins the provided one, its `fill` fills it, and the placement's `visible`
 * governs it — around it when the provided node has a condition of its own, so
 * both must hold.
 */
export function placed(provided: SpecNode, placement: { style?: unknown; visible?: unknown; fill?: unknown }): SpecNode {
  const style = mergeStyles(provided.style as Style | undefined, placement.style as Style | undefined);
  const fill = provided.fill === true || placement.fill === true;
  const styled: SpecNode = { ...provided, ...(style === undefined ? {} : { style }), fill };
  if (placement.visible == null) return styled;
  if (styled.visible === undefined) return { ...styled, visible: placement.visible };
  return { type: "box", children: [styled], press: null, visible: placement.visible, fill };
}

/**
 * `node` with the display of every `link` and `command` it holds, at any depth,
 * turned into what a renderer receives and the icon file it is drawn from
 * served; a link written without one stays inline, a command is drawn by its text.
 */
export async function withLinkButtons(node: AuthoredNode, ctx: ResourceContext, where: string): Promise<{ node: AuthoredNode; assets: AssetFile[] }> {
  const drawnByText = node.type === "command" || node.type === "button";
  if (drawnByText && node.button == null) return { node: { ...node, button: { type: "text", size: null } }, assets: [] };
  if ((node.type === "link" || drawnByText) && node.button != null) {
    const owner = `the ${node.type} node at ${where}`;
    const drawn = await buttonSpec(await providedButton(node.button, ctx, () => `'button' of ${owner}`), owner, "button.icon");
    return { node: { ...node, button: drawn.spec }, assets: drawn.assets };
  }
  const assets: AssetFile[] = [];
  const each = async (nodes: AuthoredNode[], at: string) => {
    const drawn: AuthoredNode[] = [];
    for (const [index, child] of nodes.entries()) {
      const next = await withLinkButtons(child, ctx, `${at}[${index}]`);
      assets.push(...next.assets);
      drawn.push(next.node);
    }
    return drawn;
  };
  const lists = nodeLists(node);
  if (lists.length > 0) {
    const drawn: AuthoredNode = { ...node };
    for (const list of lists) if (Array.isArray(node[list])) drawn[list] = await each(node[list] as AuthoredNode[], `${where}.${list}`);
    return { node: drawn, assets };
  }
  if (node.type === "tabs" && Array.isArray(node.tabs)) {
    const tabs: AuthoredTab[] = [];
    for (const [index, tab] of (node.tabs as AuthoredTab[]).entries()) {
      tabs.push(Array.isArray(tab.children) ? { ...tab, children: await each(tab.children, `${where}.tabs[${index}].children`) } : tab);
    }
    return { node: { ...node, tabs }, assets };
  }
  return { node, assets };
}

/**
 * `node` with the destination of every `to` it holds, at any depth — a link's,
 * a menu item's, a `value` node's, a `list` column's and a container's press —
 * turned into what a renderer receives. Runs before {@link presented}, which
 * reads `to` as given.
 */
export async function withDestinations(node: AuthoredNode, ctx: ResourceContext, where: string): Promise<AuthoredNode> {
  const destination = (value: unknown, at: string) => destinationAt(value, ctx, () => `'${at}' of the ${node.type} node at ${where}`);
  if (node.type === "tabs" && Array.isArray(node.tabs)) {
    const tabs: AuthoredTab[] = [];
    for (const [index, tab] of (node.tabs as AuthoredTab[]).entries()) {
      if (!Array.isArray(tab.children)) {
        tabs.push(tab);
        continue;
      }
      const children: AuthoredNode[] = [];
      for (const [at, child] of tab.children.entries()) children.push(await withDestinations(child, ctx, `${where}.tabs[${index}].children[${at}]`));
      tabs.push({ ...tab, children });
    }
    return { ...node, tabs };
  }
  const lists = nodeLists(node);
  if (lists.length > 0) {
    const resolved: AuthoredNode = { ...node };
    if (isPressable(node.type) && node.press != null) {
      resolved.press = await pressSpec(node.press as PressConfig, ctx, `the ${node.type} node at ${where}`);
    }
    for (const list of lists) {
      if (!Array.isArray(node[list])) continue;
      const children: AuthoredNode[] = [];
      for (const [index, child] of (node[list] as AuthoredNode[]).entries()) children.push(await withDestinations(child, ctx, `${where}.${list}[${index}]`));
      resolved[list] = children;
    }
    return resolved;
  }
  if (node.type === "menu" && Array.isArray(node.items)) {
    const items: AuthoredNode[] = [];
    for (const [index, item] of (node.items as AuthoredNode[]).entries()) items.push(await withDestinations(item, ctx, `${where}.items[${index}]`));
    return { ...node, items };
  }
  if (node.type === "list" && Array.isArray(node.columns)) {
    const columns: AuthoredColumn[] = [];
    for (const [index, column] of (node.columns as AuthoredColumn[]).entries()) {
      columns.push(column.to == null ? column : { ...column, to: await destination(column.to, `columns[${index}].to`) });
    }
    return { ...node, columns };
  }
  if ((node.type === "link" || node.type === "value") && node.to != null) return { ...node, to: await destination(node.to, "to") };
  return node;
}

/**
 * A node with what its roots say about the values it names, through every
 * container: a `value` or `time` node's `present`, a `list` node's column
 * headers and each column's `present`, a time's `relative`, and each bound
 * action of a `list`, `button` or `markdown` node
 * held to its mutation ({@link pendingMutationCall}), the mutation
 * still the instance for whoever places the node to provide; a `command` node
 * is held to a command one of its roots offers. A member holding nothing is one left out, a bar's region `[]`, a
 * container's `press` null, and
 * `fill` is the one written; `when` is kept, for whoever decides delivery.
 */
export function presented(node: AuthoredNode, roots: RootShapes, reader: ShapeReader, where: string): AuthoredNode {
  const own: AuthoredNode = { ...withoutAbsent(node), fill: node.fill === true };
  if (own.type === "tabs" && Array.isArray(own.tabs)) {
    return {
      ...own,
      size: own.size ?? null,
      tabs: (own.tabs as AuthoredTab[]).map((tab, index) =>
        Array.isArray(tab.children)
          ? { ...tab, children: tab.children.map((child, at) => presented(child, roots, reader, `${where}.tabs[${index}].children[${at}]`)) }
          : tab,
      ),
    };
  }
  if (own.type === "query") {
    const queried = queryInstanceOf(own.query, reader.ctx, where);
    const spec = queried.spec();
    const listed: AuthoredNode = { ...own };
    for (const list of QUERY_LISTS) {
      const listRoots = queryListRoots(spec, list, roots, reader, queried.formShape());
      listed[list] = queryListOf(own, list).map((child, index) => presented(child, listRoots, reader, `${where}.${list}[${index}]`));
    }
    return listed;
  }
  if (own.type === "bar") for (const list of nodeLists(own)) own[list] ??= [];
  if (isPressable(own.type)) own.press ??= null;
  const lists = nodeLists(own);
  if (lists.length > 0) {
    const shown: AuthoredNode = { ...own };
    for (const list of lists) {
      shown[list] = (own[list] as AuthoredNode[]).map((child, index) => presented(child, roots, reader, `${where}.${list}[${index}]`));
    }
    return shown;
  }
  if (own.type === "command") {
    commandAt(own.command as PathBinding, roots, reader, `${where}.command`);
    return own;
  }
  if (own.type === "link") return { ...own, button: own.button ?? null };
  if (own.type === "badge") return { ...own, size: own.size ?? null };
  if (own.type === "menu" && Array.isArray(own.items)) {
    return {
      ...own,
      size: own.size ?? null,
      items: (own.items as AuthoredNode[]).map((item, index) => presented(item, roots, reader, `${where}.items[${index}]`)),
    };
  }
  if (own.type === "value") {
    const target = shapeOf(chainOf(own.value as Binding), roots, reader, `${where}.value`);
    const present = presentation(target, reader, `${where}.value`);
    return {
      ...own,
      ...(present ? { present } : {}),
      labels: shapeLabels(target),
    };
  }
  if (own.type === "time") {
    const present = timePresentation(shapeOf(chainOf(own.value as Binding), roots, reader, `${where}.value`), chainOf(own.value as Binding), reader, `${where}.value`);
    return { ...own, relative: own.relative ?? null, ...(present ? { present } : {}) };
  }
  if (own.type === "list") {
    const rows = shapeOf(chainOf(own.rows as Binding), roots, reader, `${where}.rows`);
    const row = rows && itemsOf(rows, reader, `${where}.rows`);
    const rowRoots: RootShapes = { ...roots, row };
    const columns = (own.columns as AuthoredColumn[]).map(({ type, header, value, relative, timeZone, to, visible, style }, index) => {
      const at = `${where}.columns[${index}]`;
      const chain = chainOf(value);
      const target = shapeOf(chain, rowRoots, reader, `${at}.value`);
      const time = type === "time";
      const present = time ? timePresentation(target, chain, reader, `${at}.value`) : presentation(target, reader, `${at}.value`);
      return {
        ...(time ? { type: "time" } : {}),
        header: columnHeader(header as TextRecord | null | undefined, chain, target),
        value,
        ...(time ? { relative: relative ?? null, ...(timeZone != null ? { timeZone } : {}) } : { labels: shapeLabels(target) }),
        ...(present ? { present } : {}),
        ...(to != null ? { to } : {}),
        ...(visible != null ? { visible } : {}),
        ...(style != null ? { style } : {}),
      };
    });
    const rowSchema = mergedSchema(row, reader);
    return withPendingActions({ ...own, ...(rowSchema ? { row: rowSchema } : {}), columns, rowActionsDisplay: own.rowActionsDisplay ?? null, size: own.size ?? null }, reader, where);
  }
  if (own.type === "markdown" && own.annotations !== null && typeof own.annotations === "object") {
    const annotations = own.annotations as Record<string, unknown>;
    const rows = shapeOf(chainOf(annotations.rows as Binding), roots, reader, `${where}.annotations.rows`);
    const rowSchema = mergedSchema(rows && itemsOf(rows, reader, `${where}.annotations.rows`), reader);
    return withPendingActions({ ...own, size: own.size ?? null, annotations: { ...annotations, ...(rowSchema ? { row: rowSchema } : {}) } }, reader, where);
  }
  if (own.type === "markdown") return withPendingActions({ ...own, size: own.size ?? null }, reader, where);
  if (own.type === "button") return withPendingActions(own, reader, where);
  return own;
}

/** A `list` column as written, its destination already resolved
 *  ({@link withDestinations}). A member holding nothing is one left out. */
interface AuthoredColumn {
  type?: string | null;
  header?: unknown;
  value: Binding;
  relative?: boolean | null;
  timeZone?: Binding | null;
  to?: unknown;
  visible?: Binding | null;
  style?: unknown;
}

const DATE_FORMATS: readonly unknown[] = ["date", "date-time"];

/** Whether a declared `type` is a string, possibly nullable, and nothing else. */
function declaresString(type: unknown): boolean {
  if (type === "string") return true;
  if (!Array.isArray(type)) return false;
  const types = type.filter((each) => each !== "null");
  return types.length === 1 && types[0] === "string";
}

/**
 * What the model says about the value a `time` node or column reads, refusing
 * a declared string with no date format — the runtime twin of the type
 * `telo check` gives the field, for a tree it did not judge.
 */
function timePresentation(target: Shape | undefined, chain: Chain | undefined, reader: ShapeReader, where: string): Record<string, unknown> | undefined {
  const present = presentation(target, reader, where);
  if (present && declaresString(present.type) && !DATE_FORMATS.includes(present.format)) {
    const written = chain ? [chain.root, ...chain.path].join(".") : "the value";
    const declared = present.format === undefined ? "with no format" : `of format ${String(present.format)}`;
    throw new RuntimeError(
      "ERR_UI_TIME_VALUE_NOT_DATE",
      `${where}: '${written}' is a string ${declared}; a time takes a string of format date or date-time. Declare that format on what it reads, or draw it with a 'value' node.`,
    );
  }
  return present;
}

/** `node` with each call it holds held to its mutation ({@link pendingMutationCall}). */
function withPendingActions(node: AuthoredNode, reader: ShapeReader, where: string): AuthoredNode {
  const entries = mutationCallsOf(node);
  if (entries.length === 0) return node;
  const places = mutationCallPlaces(node);
  const pending = entries.map((entry, index) =>
    pendingMutationCall(entry as unknown as MutationCallConfig, reader.ctx, where, places[index], "call"),
  );
  return withMutationCalls(node, pending as unknown as Record<string, unknown>[]);
}

/**
 * A `menu` node as delivered: the items whose `when` is not false, each without
 * its `when`, without a member holding nothing and drawn inline (`button` is
 * null). Nothing when no item is delivered — a menu with nothing to choose is
 * left out, like a node switched off.
 */
export function deliveredMenu<T extends Record<string, unknown>>(menu: T): T | undefined {
  const items = (menu.items as AuthoredNode[])
    .filter((item) => item.when !== false)
    .map((item) => {
      const { when, ...kept } = withoutAbsent(item);
      return { ...kept, button: null };
    });
  return items.length === 0 ? undefined : { ...menu, items };
}

/** Every tab keyed by the slug of the source text it was written with
 *  (see {@link sourceKeys}), over every tab whatever its `when`; a tab keyed
 *  already keeps its key. */
function keyedTabs(tabs: AuthoredTab[]): AuthoredTab[] {
  const keys = sourceKeys(tabs.map((tab) => tab.text), "tab");
  return tabs.map((tab, index) => (typeof tab.key === "string" ? tab : { ...tab, key: keys[index] }));
}

/**
 * The tabs of a `tabs` node as delivered: every tab keyed, then the tabs
 * whose `when` is not false, each without its `when` and without a member
 * holding nothing. Nothing when no tab is delivered — a `tabs` node with
 * nothing to show is left out, like a node switched off.
 */
export function deliveredTabs(tabs: AuthoredTab[]): AuthoredTab[] | undefined {
  const delivered = keyedTabs(tabs)
    .filter((tab) => tab.when !== false)
    .map((tab) => {
      const kept: AuthoredTab = {};
      for (const [key, value] of Object.entries(tab)) if (key !== "when" && value !== null && value !== undefined) kept[key] = value;
      return kept;
    });
  return delivered.length === 0 ? undefined : delivered;
}

/**
 * Refuses a command node whose binding is not a chain to a command a root in
 * scope offers (a `Ui.Command` member of it): the runtime twin of the type the
 * analyzer gives each root a region binds.
 */
function commandAt(binding: PathBinding, roots: RootShapes, reader: ShapeReader, where: string): void {
  const id = canonicalTypeSchemaId("Ui", "Command");
  const command = reader.ctx.lookupSchema(id);
  const target = shapeOf(isChain(binding) ? binding : undefined, roots, reader, where);
  const offered = target?.some(({ root }) => root === command || root.$id === id) === true;
  if (offered) return;
  const written = isChain(binding) ? `'${[binding.root, ...binding.path].join(".")}'` : "a fixed value";
  throw new RuntimeError(
    "ERR_UI_COMMAND_UNRESOLVED",
    `${where}: the command node names ${written}, which is no command a root in scope offers. Name a command of a root the place binds, such as 'chat.exportTranscript' in a chat's header.`,
  );
}

/** The shape the place a chain names is declared as, where its root says. */
function shapeOf(chain: Chain | undefined, roots: RootShapes, reader: ShapeReader, where: string): Shape | undefined {
  if (!chain) return undefined;
  const root = roots[chain.root];
  return root && schemaAt(root, chain.path, reader, where);
}

/** `node` with every member holding nothing left out. */
function withoutAbsent(node: AuthoredNode): AuthoredNode {
  const kept: AuthoredNode = { type: node.type };
  for (const [key, value] of Object.entries(node)) {
    if (value === null || value === undefined) continue;
    kept[key] = value;
  }
  return kept;
}
