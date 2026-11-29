export interface FlowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowViewport {
  x: number;
  y: number;
  zoom: number;
}

/**
 * The viewport that brings `node` fully into a canvas of `size`, moved no more
 * than needed; null when it is already in view. A node larger than the canvas
 * is aligned to the top-left margin.
 */
export function viewportRevealing(
  viewport: FlowViewport,
  node: FlowRect,
  size: { width: number; height: number },
  margin = 24,
): FlowViewport | null {
  const axis = (position: number, extent: number, available: number): number => {
    const start = position;
    const end = position + extent;
    if (extent > available - 2 * margin || start < margin) return margin - start;
    if (end > available - margin) return available - margin - end;
    return 0;
  };
  const dx = axis(node.x * viewport.zoom + viewport.x, node.width * viewport.zoom, size.width);
  const dy = axis(node.y * viewport.zoom + viewport.y, node.height * viewport.zoom, size.height);
  return dx === 0 && dy === 0 ? null : { ...viewport, x: viewport.x + dx, y: viewport.y + dy };
}

/**
 * What to do about the selected node once, when the selection or the layout
 * changes: bring it into view the first time it is both selected and placed —
 * a node chosen from a list, or created, may be anywhere — and leave the
 * viewport alone afterwards, so a reader who pans away is not pulled back.
 * `revealed` is the id already brought into view, to be carried to the next call.
 */
export function revealOnSelection(
  revealed: string | undefined,
  selected: string | undefined,
  placed: FlowRect | undefined,
  viewport: FlowViewport,
  size: { width: number; height: number },
): { revealed: string | undefined; viewport: FlowViewport | null } {
  if (!selected) return { revealed: undefined, viewport: null };
  if (!placed || revealed === selected) return { revealed, viewport: null };
  return { revealed: selected, viewport: viewportRevealing(viewport, placed, size) };
}
