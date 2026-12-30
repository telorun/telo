import { Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fillAttribute, styleAttribute } from "./bindings.js";
import type { Binding } from "./delegated.js";
import { Node, Shown, type SpecNode } from "./nodes.js";
import { useKeptNodes } from "./placed-nodes.js";
import { NearContext, RendererContext } from "./renderer-context.js";

/** How far beyond the viewport a cell's content still sends its reads. */
const MARGIN = "100% 0px";

interface GridCell {
  columns: number;
  compactColumns: number;
  content: SpecNode;
}

/** The conditions that hide a cell's whole content: its own `visible`, and the
 *  one of the single node a box holds that does nothing but hold it — the shape
 *  two stacked conditions are delivered as. */
function hidingConditions(node: SpecNode): Binding[] {
  const own = node.visible === undefined ? [] : [node.visible as Binding];
  const wraps = node.type === "box" && node.press == null && node.style === undefined && node.children.length === 1;
  return wraps ? [...own, ...hidingConditions(node.children[0])] : own;
}

/** One cell. Its content is drawn wherever it stands and reads only while the
 *  cell is near the viewport, so a tall grid costs what is looked at. Far is not
 *  hidden: coming near reads only what was not read or is due. Where the
 *  browser has no intersection observer, every cell reads. */
function Cell({ content, columns }: { content: SpecNode; columns: number }): ReactNode {
  const outer = useContext(NearContext);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const observer = useRef<IntersectionObserver | undefined>(undefined);
  const ref = useCallback((element: Element | null) => {
    observer.current?.disconnect();
    observer.current = undefined;
    if (!element || typeof IntersectionObserver === "undefined") return;
    observer.current = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setNear(entry.isIntersecting);
      },
      { rootMargin: MARGIN },
    );
    observer.current.observe(element);
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return (
    <div ref={ref} data-telo-part="grid-cell" data-columns={columns} data-fill={fillAttribute(content)}>
      <NearContext.Provider value={outer && near}>
        <Node node={content} />
      </NearContext.Provider>
    </div>
  );
}

/** A grid of twelve columns: each cell takes the span in force. A cell whose
 *  content is hidden is hidden with it, so it takes no column. A cell is its
 *  content's: in a changed grid the content still there keeps its cell, and so
 *  what it read, wherever it now stands. */
export function GridNode({ node }: { node: SpecNode }): ReactNode {
  const { compact } = useContext(RendererContext);
  const cells = node.cells as GridCell[];
  const placed = useKeptNodes(useMemo(() => cells.map(({ content }) => content), [cells]));
  return (
    <div data-telo-part="grid" data-fill={fillAttribute(node)} data-style={styleAttribute(node.style)}>
      {placed.map(({ key, node: content }, index) => (
        <Fragment key={key}>
          {hidingConditions(content).reduceRight<ReactNode>(
            (held, condition) => <Shown condition={condition}>{held}</Shown>,
            <Cell content={content} columns={compact ? cells[index]!.compactColumns : cells[index]!.columns} />,
          )}
        </Fragment>
      ))}
    </div>
  );
}
