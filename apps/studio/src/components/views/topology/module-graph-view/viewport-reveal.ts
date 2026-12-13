import { getViewportForBounds } from "@xyflow/react";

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

/** Marks an element drawn over a canvas, which a node revealed there is kept clear of. */
export const CANVAS_OVERLAY = "data-canvas-overlay";

/** How much of each edge of a canvas something drawn over it covers, in pixels. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * The insets that keep a node clear of what is drawn over a canvas: each
 * overlay (in the canvas's own coordinates) is cleared from the edge where
 * that costs the least room. One covering half the canvas or more along that
 * edge leaves nothing to reveal into, and is ignored.
 */
export function overlayInsets(size: { width: number; height: number }, overlays: readonly FlowRect[]): Insets {
  const insets = { ...NO_INSETS };
  for (const overlay of overlays) {
    const left = Math.max(0, overlay.x);
    const top = Math.max(0, overlay.y);
    const right = Math.min(size.width, overlay.x + overlay.width);
    const bottom = Math.min(size.height, overlay.y + overlay.height);
    if (right <= left || bottom <= top) continue;
    const options: [keyof Insets, number, number][] = [
      ["top", bottom, size.height],
      ["bottom", size.height - top, size.height],
      ["left", right, size.width],
      ["right", size.width - left, size.width],
    ];
    const [edge, room, extent] = options.reduce((best, option) => (option[1] < best[1] ? option : best));
    if (room >= extent / 2) continue;
    insets[edge] = Math.max(insets[edge], room);
  }
  return insets;
}

/**
 * Fit padding per edge, in pixels: the room an overlay covers on that edge
 * plus a margin. Spelled `<n>px`, since xyflow reads a bare number as a share
 * of the viewport.
 */
export function fitPadding(insets: Insets = NO_INSETS, margin = 24): Record<keyof Insets, `${number}px`> {
  return {
    top: `${insets.top + margin}px`,
    bottom: `${insets.bottom + margin}px`,
    left: `${insets.left + margin}px`,
    right: `${insets.right + margin}px`,
  };
}

/** The least zoom a canvas opens at: text below it is not read. */
export const READABLE_ZOOM = 0.6;

/**
 * Where a canvas opens: the whole graph fitted clear of `insets`, unless that
 * takes a zoom below {@link READABLE_ZOOM} — then at that zoom with the
 * graph's top-left corner in the top-left of the room, moved only as far as
 * keeps `entry` (the node the module starts from) in view.
 */
export function openingViewport(
  graph: FlowRect,
  entry: FlowRect | undefined,
  size: { width: number; height: number },
  insets: Insets = NO_INSETS,
  zoomRange: { min: number; max: number } = { min: 0.1, max: 1 },
  margin = 24,
): FlowViewport {
  const fit = getViewportForBounds(graph, size.width, size.height, zoomRange.min, zoomRange.max, fitPadding(insets, margin));
  if (fit.zoom >= READABLE_ZOOM) return fit;
  const zoom = READABLE_ZOOM;
  const left = insets.left + margin;
  const top = insets.top + margin;
  let x = left - graph.x * zoom;
  let y = top - graph.y * zoom;
  if (entry && (entry.x + entry.width) * zoom + x > size.width - insets.right - margin) x = left - entry.x * zoom;
  if (entry && (entry.y + entry.height) * zoom + y > size.height - insets.bottom - margin) y = top - entry.y * zoom;
  return { x, y, zoom };
}

/** The smallest rectangle holding every one of `rects`. */
export function unionRect(rects: readonly FlowRect[]): FlowRect | undefined {
  if (rects.length === 0) return undefined;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((r) => r.x + r.width)) - x,
    height: Math.max(...rects.map((r) => r.y + r.height)) - y,
  };
}

/**
 * The viewport that brings `node` fully into a canvas of `size`, clear of
 * `insets`, moved no more than needed; null when it is already in view. A
 * node larger than the room left is aligned to the top-left margin.
 */
export function viewportRevealing(
  viewport: FlowViewport,
  node: FlowRect,
  size: { width: number; height: number },
  insets: Insets = NO_INSETS,
  margin = 24,
): FlowViewport | null {
  const axis = (position: number, extent: number, available: number, before: number, after: number): number => {
    const start = position;
    const end = position + extent;
    const low = before + margin;
    const high = available - after - margin;
    if (extent > high - low || start < low) return low - start;
    if (end > high) return high - end;
    return 0;
  };
  const dx = axis(node.x * viewport.zoom + viewport.x, node.width * viewport.zoom, size.width, insets.left, insets.right);
  const dy = axis(node.y * viewport.zoom + viewport.y, node.height * viewport.zoom, size.height, insets.top, insets.bottom);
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
  insets: Insets = NO_INSETS,
): { revealed: string | undefined; viewport: FlowViewport | null } {
  if (!selected) return { revealed: undefined, viewport: null };
  if (!placed || revealed === selected) return { revealed, viewport: null };
  return { revealed: selected, viewport: viewportRevealing(viewport, placed, size, insets) };
}
