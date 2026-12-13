import { getViewportForBounds } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
  fitPadding,
  openingViewport,
  overlayInsets,
  READABLE_ZOOM,
  revealOnSelection,
  unionRect,
  viewportRevealing,
} from "./viewport-reveal";

const size = { width: 400, height: 300 };
const node = { x: 100, y: 50, width: 100, height: 60 };

describe("viewportRevealing", () => {
  it("leaves a node already in view", () => {
    expect(viewportRevealing({ x: 0, y: 0, zoom: 1 }, node, size)).toBeNull();
  });

  it("pans a node hidden past the right edge into view, by the least amount", () => {
    const next = viewportRevealing({ x: 0, y: 0, zoom: 1 }, node, { width: 180, height: 300 });
    expect(next).toEqual({ x: -44, y: 0, zoom: 1 });
  });

  it("accounts for zoom and the left edge", () => {
    const next = viewportRevealing({ x: -300, y: 0, zoom: 2 }, node, size);
    expect(next).toEqual({ x: -176, y: 0, zoom: 2 });
  });
});

describe("revealOnSelection", () => {
  const home = { x: 0, y: 0, zoom: 1 };
  const far = { x: 900, y: 50, width: 100, height: 60 };

  it("brings a node into view the first time it is selected and placed", () => {
    const first = revealOnSelection(undefined, "api", far, home, size);
    expect(first.revealed).toBe("api");
    expect(first.viewport).not.toBeNull();
  });

  it("waits for the layout to place a node just created", () => {
    expect(revealOnSelection(undefined, "api", undefined, home, size)).toEqual({
      revealed: undefined,
      viewport: null,
    });
  });

  it("does not pull a reader back once the node was revealed, and forgets it when nothing is selected", () => {
    expect(revealOnSelection("api", "api", far, home, size).viewport).toBeNull();
    expect(revealOnSelection("api", undefined, far, home, size).revealed).toBeUndefined();
  });
});

describe("revealing clear of what is drawn over the canvas", () => {
  // An "Add resource" button in the top-left corner, a fit button bottom-left,
  // and a side bar beside the canvas, outside it.
  const overlays = [
    { x: 15, y: 15, width: 140, height: 32 },
    { x: 15, y: 260, width: 26, height: 26 },
    { x: -224, y: 0, width: 224, height: 300 },
  ];

  it("clears each overlay from the edge where that costs the least room", () => {
    expect(overlayInsets(size, overlays)).toEqual({ top: 47, right: 0, bottom: 40, left: 0 });
  });

  it("ignores an overlay covering half the canvas or more, which leaves nothing to reveal into", () => {
    expect(overlayInsets(size, [{ x: 0, y: 0, width: 400, height: 200 }])).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("pans a node under the top-left button down below it", () => {
    const under = { x: 20, y: 30, width: 100, height: 60 };
    const next = viewportRevealing({ x: 0, y: 0, zoom: 1 }, under, size, overlayInsets(size, overlays));
    expect(next).toEqual({ x: 4, y: 41, zoom: 1 });
  });

  it("reveals a called node together with the list it is called from", () => {
    const targets = { x: -150, y: 40, width: 120, height: 80 };
    const called = { x: 100, y: 60, width: 100, height: 40 };
    const both = unionRect([targets, called])!;
    expect(both).toEqual({ x: -150, y: 40, width: 350, height: 80 });
    expect(viewportRevealing({ x: 0, y: 0, zoom: 1 }, both, size)).toEqual({ x: 174, y: 0, zoom: 1 });
  });

  it("fits a graph clear of them by a margin, as xyflow reads the padding", () => {
    // Paddings: 71px top (the button and the margin), 64px bottom, the margin alone on each side.
    const graph = { x: 0, y: 0, width: 560, height: 420 };
    const fit = getViewportForBounds(graph, size.width, size.height, 0.1, 1, fitPadding(overlayInsets(size, overlays)));
    expect(fit.zoom).toBeCloseTo((300 - 71 - 64) / 420);
    expect(fit.y).toBeGreaterThanOrEqual(71);
  });
});

describe("where a canvas opens", () => {
  const insets = { top: 47, right: 0, bottom: 40, left: 0 };

  it("fits the whole graph where that stays readable", () => {
    const graph = { x: 0, y: 0, width: 300, height: 150 };
    expect(openingViewport(graph, undefined, size, insets)).toEqual(
      getViewportForBounds(graph, size.width, size.height, 0.1, 1, fitPadding(insets)),
    );
  });

  it("opens a graph too large to read fitted at the readable zoom, its top-left corner in the room's", () => {
    const graph = { x: -100, y: -50, width: 2000, height: 1500 };
    expect(getViewportForBounds(graph, size.width, size.height, 0.1, 1, fitPadding(insets)).zoom).toBeLessThan(READABLE_ZOOM);
    expect(openingViewport(graph, { x: -100, y: 0, width: 200, height: 100 }, size, insets)).toEqual({
      x: 24 + 100 * READABLE_ZOOM,
      y: 71 + 50 * READABLE_ZOOM,
      zoom: READABLE_ZOOM,
    });
  });

  it("moves that corner only as far as brings the entry node into view", () => {
    const graph = { x: 0, y: 0, width: 2000, height: 1500 };
    expect(openingViewport(graph, { x: 0, y: 600, width: 200, height: 100 }, size, insets)).toEqual({
      x: 24,
      y: 71 - 600 * READABLE_ZOOM,
      zoom: READABLE_ZOOM,
    });
  });
});
