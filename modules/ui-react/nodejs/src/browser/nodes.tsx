import { Component, useContext, useMemo, type CSSProperties, type ReactNode, type Ref } from "react";
import { fillAttribute, styleAttribute, type Style } from "./bindings.js";
import { useClockPlace, useClockSite } from "./clock-site.js";
import { evaluate, holds, readsRoot, rowProperty, type Binding } from "./delegated.js";
import { StepContext, stepOf } from "./control-size.js";
import { useTextNode, ValueError } from "./value-error.js";
import { Displayed, type ButtonSpec } from "./display-button.js";
import { ChartNode } from "./chart/chart-node.js";
import type { ChartNodeSpec } from "./chart/chart-spec.js";
import { ChatNode, type ChatNodeSpec } from "./chat/chat-node.js";
import { CommandNode } from "./command-node.js";
import { ComponentNode } from "./component.js";
import { DestinationAnchor, resolveDestination, type DestinationWire } from "./destination.js";
import { Filters } from "./filters.js";
import { Form } from "./form.js";
import { FragmentNode } from "./fragment-node.js";
import { CollapsibleNode } from "./collapsible-node.js";
import { GridNode } from "./grid-node.js";
import { ControlsContext, useControl } from "./effective-controls.js";
import { useHostStore } from "./host.js";
import { linkAddress } from "./link-address.js";
import { ListView, type ListColumn } from "./list.js";
import { Listing } from "./listing.js";
import type { ActionsSetting } from "./row-actions-display.js";
import { ButtonNode, type ButtonNodeSpec } from "./button-node.js";
import { MarkdownNode, type MarkdownNodeSpec } from "./markdown/markdown-node.js";
import { MenuNode } from "./menu-node.js";
import { anchorRef } from "./node-anchors.js";
import { Press, type PressSpec } from "./press.js";
import { QueryNode } from "./query-node.js";
import { RelatedContext, RelatedValue } from "./related-labels.js";
import { EmbeddedContext, RecordLinkContext, RendererContext, RootsContext, underMount, type Embedding } from "./renderer-context.js";
import { NavbarNode, NavigationColumnNode, type NavbarNodeSpec, type NavigationColumnNodeSpec } from "./site-navigation.js";
import { SplitNode, type SplitNodeSpec } from "./split-view.js";
import { InSight } from "./sight.js";
import { TabsNode } from "./tabs-node.js";
import { TimeValue } from "./time-value.js";
import { usePresentValue } from "./presented-text.js";
import { Presented, ValueLink } from "./value-cell.js";
import { formatOwn, holdsOwn, TextsContext, useSay, useText } from "./texts.js";
import { errorSpec, type ErrorSpec } from "./ui-error.js";

/** A node of a page document. */
export type SpecNode = { type: string; style?: Style; fill?: boolean } & Record<string, any>;

export function ErrorNode({ error }: { error: ErrorSpec }) {
  const texts = useContext(TextsContext);
  // Before the application's texts arrive, what stands for them is shown.
  const message = error.text && holdsOwn(texts, error.text.key) ? formatOwn(texts, error.text.key, error.text.values) : error.message;
  return (
    <div data-telo-part="error" role="alert">
      <ErrorGlyph />
      <span data-telo-part="error-code">{error.code}</span>
      <span data-telo-part="error-message">{message}</span>
    </div>
  );
}

/** What keeps an error node drawable whatever the glyph does. */
class GlyphBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * An error node's glyph. Drawn by a theme's icon that fails, the node would
 * fail drawing its own failure; so it is drawn without one instead, while every
 * other icon of that theme draws the failure where it stands.
 */
function ErrorGlyph() {
  const effective = useContext(ControlsContext);
  if (effective.failures.Icon) return null;
  const Icon = effective.components.Icon;
  return (
    <GlyphBoundary>
      <Icon name="alert" />
    </GlyphBoundary>
  );
}

/** The loading notice; `ref`, `index` and `style` place it as a row of a windowed list. */
export function Loading({ ref, index, style, role = "status" }: { ref?: Ref<HTMLDivElement>; index?: number; style?: CSSProperties; role?: "status" | "presentation" }) {
  const say = useSay();
  const Icon = useControl("Icon");
  return (
    <div data-telo-part="loading" role={role} ref={ref} data-index={index} style={style}>
      <Icon name="loading" />
      {say("loading")}
    </div>
  );
}

export function Nodes({ nodes }: { nodes: SpecNode[] }) {
  return nodes.map((node, index) => <Node key={index} node={node} />);
}

interface NodeBoundaryState {
  node: SpecNode;
  error?: ErrorSpec;
}

/** What keeps one node's failure its own: a node that throws while it is drawn
 *  is replaced by the error node, until the page hands over another node. */
class NodeBoundary extends Component<{ node: SpecNode; children: ReactNode }, NodeBoundaryState> {
  state: NodeBoundaryState = { node: this.props.node };

  static getDerivedStateFromProps(props: { node: SpecNode }, state: NodeBoundaryState): NodeBoundaryState | null {
    return props.node === state.node ? null : { node: props.node, error: undefined };
  }

  static getDerivedStateFromError(error: unknown): Partial<NodeBoundaryState> {
    return { error: errorSpec(error, "ERR_UI_NODE_INVALID") };
  }

  render() {
    return this.state.error ? <ErrorNode error={this.state.error} /> : this.props.children;
  }
}

/** One node, inside a boundary of its own. */
export function Node({ node }: { node: SpecNode }): ReactNode {
  const embedded = useContext(EmbeddedContext);
  // A node's step is its own: what it holds takes none from the node holding it.
  const inside = (
    <StepContext.Provider value={stepOf(node)}>
      <NodeBoundary node={node}>
        <Drawn node={node} embedded={embedded} />
      </NodeBoundary>
    </StepContext.Provider>
  );
  // Only the node itself is embedded: what it draws beneath is not.
  const drawn = <EmbeddedContext.Provider value={false}>{inside}</EmbeddedContext.Provider>;
  return node.visible === undefined ? drawn : <Shown condition={node.visible as Binding}>{drawn}</Shown>;
}

/**
 * Content a condition decides is drawn. While it does not hold the content
 * stays mounted, out of sight — keeping what it holds — and starts no request;
 * what it read is read again once it is drawn.
 */
export function Shown({ condition, children }: { condition: Binding; children: ReactNode }) {
  const roots = useContext(RootsContext);
  useClockSite(readsRoot(condition, "clock"), () => String(holds(condition, roots)));
  // Only an expression that answers `true` draws the content: nothing and a failure do not.
  const drawn = holds(condition, roots);
  return <InSight shown={drawn}>{children}</InSight>;
}

/** The nodes that draw one thing from their own values. */
const LEAVES = new Set(["text", "badge", "link", "image", "svg", "value", "time"]);
const NO_BINDINGS: readonly Binding[] = [];

/** One node, drawn as plain elements carrying the part it is. */
function Drawn({ node, embedded }: { node: SpecNode; embedded: Embedding }): ReactNode {
  const store = useHostStore();
  const environment = useContext(RendererContext);
  const roots = useContext(RootsContext);
  const related = useContext(RelatedContext);
  const ofRecord = useContext(RecordLinkContext) === "all";
  const text = useText();
  const textNode = useTextNode();
  const presentValue = usePresentValue();
  const style = styleAttribute(node.style);
  const fill = fillAttribute(node);
  // A node of one element is judged by what its values come to; a node holding others leaves that to them.
  // Its `visible` is `Shown`'s place.
  const own = useMemo(() => (LEAVES.has(node.type) ? { ...node, visible: undefined } : NO_BINDINGS), [node]);
  useClockPlace([own], roots);
  // An app-relative address is the application's own: it lives under the mount.
  const local = (address: string) => underMount(environment.prefix, address);
  switch (node.type) {
    case "box":
    case "stack":
      return (
        <div ref={anchorRef(node)} data-telo-part={node.type} data-fill={fill} data-style={style}>
          {node.press != null && <Press press={node.press as PressSpec} />}
          <Nodes nodes={node.children} />
        </div>
      );
    case "card":
      return (
        <div ref={anchorRef(node)} data-telo-part="card" data-fill={fill} data-style={style}>
          {node.press != null && <Press press={node.press as PressSpec} />}
          {(node.children as SpecNode[]).map((child, index) => (
            // A listing or a list standing directly in a card draws no frame inside the card's.
            <EmbeddedContext.Provider key={index} value={child.type === "listing" || child.type === "list" ? "card" : false}>
              <Node node={child} />
            </EmbeddedContext.Provider>
          ))}
        </div>
      );
    case "bar":
      return (
        <div data-telo-part="bar" data-fill={fill} data-style={style}>
          {(["start", "center", "end"] as const).map((region) => (
            <div key={region} data-telo-part={`bar-${region}`}>
              <Nodes nodes={node[region]} />
            </div>
          ))}
        </div>
      );
    case "command":
      return <CommandNode node={node as unknown as Parameters<typeof CommandNode>[0]["node"]} />;
    case "columns":
      return (
        <div ref={anchorRef(node)} data-telo-part="columns" data-fill={fill} data-style={style}>
          {node.press != null && <Press press={node.press as PressSpec} />}
          {(node.children as SpecNode[]).map((child, index) => (
            <div key={index} data-telo-part="column">
              <Node node={child} />
            </div>
          ))}
        </div>
      );
    case "grid":
      return <GridNode node={node} />;
    case "text": {
      const names = [node.style ?? []].flat();
      const Element = names.includes("title") ? "h1" : names.includes("heading") ? "h2" : names.includes("subheading") ? "h3" : "p";
      return (
        <Element data-telo-part="text" data-fill={fill} data-style={style}>
          {textNode(node.text)}
        </Element>
      );
    }
    case "badge":
      return (
        <span data-telo-part="badge" data-size={stepOf(node) ?? undefined} data-fill={fill} data-style={style}>
          {textNode(node.text)}
        </span>
      );
    case "link": {
      // An address that does not resolve inside this application, or at all, is plain text.
      const destination = resolveDestination(node.to as DestinationWire, roots, "'link' to");
      const href = destination === undefined ? undefined : linkAddress(store, destination.address);
      if (destination === undefined || href === undefined) {
        return (
          <span data-telo-part="text" data-fill={fill} data-style={style}>
            {text(node.text)}
          </span>
        );
      }
      const button = node.button as ButtonSpec | null | undefined;
      const naming = text(node.text);
      if (button == null) {
        return (
          <DestinationAnchor ref={anchorRef(node)} destination={destination} naming={naming} data-telo-part="link" data-record={ofRecord ? "true" : undefined} data-fill={fill} data-style={style} href={href}>
            {naming}
          </DestinationAnchor>
        );
      }
      return (
        <Displayed display={button} text={naming} glyph="go">
          <DestinationAnchor ref={anchorRef(node)} destination={destination} naming={naming} data-telo-part="link" data-record={ofRecord ? "true" : undefined} data-button={button.type} data-fill={fill} data-style={style} href={href} />
        </Displayed>
      );
    }
    case "markdown":
      return <MarkdownNode node={node as unknown as MarkdownNodeSpec} />;
    case "menu":
      return <MenuNode node={node} />;
    case "collapsible":
      return <CollapsibleNode node={node} />;
    case "tabs":
      return <TabsNode node={node} />;
    case "image":
      return <img data-telo-part="image" data-fill={fill} data-style={style} src={local(node.src)} alt={text(node.alt)} />;
    case "svg":
      // As an image: markup drawn this way cannot run script or reach the page.
      return (
        <img
          data-telo-part="svg"
          data-fill={fill}
          data-style={style}
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(node.markup)}`}
          alt={text(node.alt)}
        />
      );
    case "value": {
      const read = evaluate(node.value as Binding, roots);
      if (read.kind === "failure") return <ValueError />;
      const value = read.kind === "value" ? read.value : undefined;
      // A record's property with a relation shows the related record's label.
      const relation = rowProperty(node.value as Binding);
      if (relation !== undefined && related && Object.hasOwn(related.relations, relation)) {
        return (
          <span data-telo-part="value" data-fill={fill} data-style={style}>
            <RelatedValue relation={relation} value={value} />
          </span>
        );
      }
      return (
        <span data-telo-part="value" data-fill={fill} data-style={style}>
          <Presented
            value={value}
            present={node.present}
            labels={node.labels}
            text={node.text === undefined ? undefined : text(node.text)}
            to={resolveDestination(node.to as DestinationWire | undefined, roots, "'value' to")}
          />
        </span>
      );
    }
    case "time": {
      const read = evaluate(node.value as Binding, roots);
      const zone = node.timeZone === undefined ? undefined : evaluate(node.timeZone as Binding, roots);
      // A zone that fails shows no time in another zone.
      if (read.kind === "failure" || zone?.kind === "failure") return <ValueError />;
      const value = read.kind === "value" ? read.value : undefined;
      const drawn = (
        <TimeValue
          value={value}
          relative={node.relative === true}
          timeZone={zone?.kind === "value" && typeof zone.value === "string" ? zone.value : undefined}
          fill={node.fill === true}
          style={style}
        />
      );
      const to = resolveDestination(node.to as DestinationWire | undefined, roots, "'time' to");
      return to === undefined ? (
        drawn
      ) : (
        <ValueLink to={to} naming={presentValue(value, node.present)}>
          {drawn}
        </ValueLink>
      );
    }
    case "list":
      return (
        <ListView
          heading={node.heading === undefined ? undefined : text(node.heading)}
          rows={node.rows}
          row={node.row}
          columns={node.columns as ListColumn[]}
          rowStyle={node.rowStyle}
          rowActions={node.rowActions}
          rowActionsDisplay={node.rowActionsDisplay as ActionsSetting}
          style={node.style}
          fill={node.fill === true}
          embedded={embedded === "card"}
        />
      );
    case "query":
      return <QueryNode node={node} />;
    case "fragment":
      return <FragmentNode node={node} />;
    case "listing":
      return <Listing node={node} embedded={embedded !== false} />;
    case "form":
      return <Form node={node} />;
    case "button":
      return <ButtonNode node={node as unknown as ButtonNodeSpec} />;
    case "filters":
      return <Filters node={node} />;
    case "component":
      return <ComponentNode node={node} />;
    case "chat":
      return <ChatNode node={node as unknown as ChatNodeSpec} embedded={embedded === "split"} />;
    case "split":
      return <SplitNode node={node as unknown as SplitNodeSpec} />;
    case "chart":
      return <ChartNode node={node as unknown as ChartNodeSpec} />;
    case "navbar":
      return <NavbarNode node={node as unknown as NavbarNodeSpec} />;
    case "navigation-column":
      return <NavigationColumnNode node={node as unknown as NavigationColumnNodeSpec} />;
    case "error":
      return <ErrorNode error={node as unknown as ErrorSpec} />;
    default:
      return (
        <ErrorNode
          error={{ type: "error", code: "ERR_UI_NODE_INVALID", message: `This renderer does not know a '${node.type}' node.` }}
        />
      );
  }
}
