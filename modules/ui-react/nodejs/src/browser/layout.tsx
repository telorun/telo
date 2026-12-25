import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type MouseEventHandler, type ReactNode } from "react";
import { useAside, type AsideSpec } from "./aside.js";
import { useHost, useHostStore } from "./host.js";
import { Nodes, type SpecNode } from "./nodes.js";
import { MutationRunner, MutationRunnerContext } from "./mutation-call.js";
import { FormRecords, FormRecordsContext } from "./form-records.js";
import { queryRoot } from "./query-root.js";
import { documentAt, layoutLocationsUrl } from "./document-locations.js";
import { BottomSlotContext, PinnedEdgesContext, RendererContext, RootsContext, TabBarReportContext, type PinnedEdges } from "./renderer-context.js";
import { documentRoots } from "./scope.js";

/** The layout document: the chrome of every page that names its id. */
export interface LayoutDocument {
  bundle: string;
  digest: string;
  id: string;
  /** How wide the header's and the footer's content is inset. */
  width: "contained" | "full";
  header: SpecNode[];
  aside?: AsideSpec;
  footer: SpecNode[];
}

/** The height of an element, kept while it is drawn; 0 until it is. */
function useHeight(element: HTMLElement | null): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (element === null) {
      setHeight(0);
      return;
    }
    const measure = () => setHeight(element.offsetHeight);
    measure();
    const watch = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    watch?.observe(element);
    return () => watch?.disconnect();
  }, [element]);
  return height;
}

/**
 * The application's frames, outermost first: each layout's header, aside and
 * footer as landmarks around what the next layout draws, and the innermost
 * around `main`, which holds the page. Without a layout it is `main` alone.
 * A header and footer span their frame, their content inset by their own
 * layout's width, whatever width the page declares.
 */
export function LayoutFrames(props: {
  layouts: LayoutDocument[];
  compact: boolean;
  fill: "true" | undefined;
  onClick: MouseEventHandler;
  children: ReactNode;
}): ReactNode {
  const { layouts, compact, fill, onClick, children } = props;
  return (
    <Frame key={layouts[0]?.id ?? ""} layouts={layouts} nested={false} compact={compact} fill={fill} onClick={onClick}>
      {children}
    </Frame>
  );
}

function Frame(props: {
  /** This frame's layout and the ones it draws inside itself; none: `main` alone. */
  layouts: LayoutDocument[];
  nested: boolean;
  compact: boolean;
  fill: "true" | undefined;
  onClick?: MouseEventHandler;
  children: ReactNode;
}): ReactNode {
  const { layouts, nested, compact, fill, onClick, children } = props;
  const layout = layouts[0];
  const inner = layouts.length > 1 ? layouts.slice(1) : undefined;
  const host = useHost();
  const store = useHostStore();
  const aside = useAside(layout?.aside);
  const [bottom, setBottom] = useState<HTMLElement | null>(null);
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const [bars, setBars] = useState<ReadonlyMap<object, number>>(new Map());
  const outside = useContext(PinnedEdgesContext);
  // The regions bind no page variables: one layout is drawn on pages with different ones.
  const { prefix } = useContext(RendererContext);
  const document = useMemo(() => (layout === undefined ? undefined : documentAt(host, layoutLocationsUrl(prefix, layout.id))), [layout, prefix]);
  const roots = useMemo(() => documentRoots(document, { query: queryRoot(undefined, host.location.search), params: {} }), [host.location.search, document]);
  const runner = useMemo(() => new MutationRunner(store.order), [store]);
  // The regions' forms are the layout's own, as its runner is.
  const forms = useMemo(() => new FormRecords(), []);
  const folded = aside?.state === "compact";
  const hasHeader = layout !== undefined && layout.header.length > 0;
  const hasFooter = layout !== undefined && layout.footer.length > 0;
  const rail = folded ? aside?.rail : null;
  const side = aside?.side;
  const reportBar = useCallback((bar: object, height: number | undefined) => {
    setBars((held) => {
      if (held.get(bar) === height) return held;
      const next = new Map(held);
      if (height === undefined) next.delete(bar);
      else next.set(bar, height);
      return next;
    });
  }, []);
  // A header scrolls away on a narrow screen, so it pins nothing there.
  const pinned = useHeight(hasHeader && !compact ? header : null);
  const barsHeight = [...bars.values()].reduce((sum, height) => sum + height, 0);
  const edges = useMemo<PinnedEdges>(() => ({ top: outside.top + pinned, bottom: outside.bottom + barsHeight }), [outside.top, outside.bottom, pinned, barsHeight]);
  // What sits at the bottom edge outside the page stays above every bar in the stack.
  useEffect(() => {
    if (inner !== undefined || edges.bottom === 0) return;
    const style = globalThis.document.documentElement.style;
    style.setProperty("--ui-react-tab-bar-height", `${edges.bottom}px`);
    return () => {
      style.removeProperty("--ui-react-tab-bar-height");
    };
  }, [inner === undefined, edges.bottom]);
  const style = { "--ui-react-pinned": `${outside.top}px`, "--ui-react-frame-top": `${edges.top}px`, "--ui-react-pinned-below": `${outside.bottom}px` } as CSSProperties;
  return (
    <div
      data-telo-part={nested ? "layout" : "app"}
      data-compact={compact ? "true" : undefined}
      data-fill={fill}
      data-side={aside !== undefined && !folded ? side : undefined}
      style={style}
      onClick={onClick}
    >
      <BottomSlotContext.Provider value={bottom}>
        <TabBarReportContext.Provider value={reportBar}>
          <RootsContext.Provider value={roots}>
            <MutationRunnerContext.Provider value={runner}>
              <FormRecordsContext.Provider value={forms}>
                {hasHeader && (
                  <header data-telo-part="header" data-width={layout.width} ref={setHeader}>
                    <div data-telo-part="header-content">
                      {side !== "end" && rail}
                      <Nodes nodes={layout.header} />
                      {side === "end" && rail}
                    </div>
                  </header>
                )}
                {side !== "end" && aside?.place("aside")}
                {!hasHeader && rail}
                {aside?.mounted}
              </FormRecordsContext.Provider>
            </MutationRunnerContext.Provider>
          </RootsContext.Provider>
          <PinnedEdgesContext.Provider value={edges}>
            {inner === undefined ? (
              children
            ) : (
              <Frame key={inner[0].id} layouts={inner} nested compact={compact} fill={fill}>
                {children}
              </Frame>
            )}
          </PinnedEdgesContext.Provider>
          <RootsContext.Provider value={roots}>
            <MutationRunnerContext.Provider value={runner}>
              <FormRecordsContext.Provider value={forms}>
                {side === "end" && aside?.place("aside")}
                {hasFooter && (
                  <footer data-telo-part="footer" data-width={layout.width}>
                    <div data-telo-part="footer-content">
                      <Nodes nodes={layout.footer} />
                    </div>
                  </footer>
                )}
              </FormRecordsContext.Provider>
            </MutationRunnerContext.Provider>
          </RootsContext.Provider>
          <div ref={setBottom} style={{ display: "contents" }} />
        </TabBarReportContext.Provider>
      </BottomSlotContext.Provider>
    </div>
  );
}
