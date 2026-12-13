import type { CanvasViewport } from "../../../model";

/** The saved viewports of one module's canvases, `<module>#<key>` in `saved`.
 *  Bound to the module the canvas is drawn for, so a save arriving after a tab
 *  switch is filed under the module it was made in, never the one switched to. */
export function moduleViewports(
  saved: Readonly<Record<string, CanvasViewport>>,
  modulePath: string,
  save: (key: string, viewport: CanvasViewport) => void,
): {
  viewportFor: (key: string) => CanvasViewport | null;
  onViewportChange: (key: string, viewport: CanvasViewport) => void;
} {
  return {
    viewportFor: (key) => saved[`${modulePath}#${key}`] ?? null,
    onViewportChange: (key, viewport) => save(`${modulePath}#${key}`, viewport),
  };
}
