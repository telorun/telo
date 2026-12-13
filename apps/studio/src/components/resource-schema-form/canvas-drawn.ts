/** Marks a property the canvas draws. The detail panel keeps it in the schema,
 *  because a sibling's type is read from it (an argument map from the call slot
 *  beside it), and no form draws it. */
const CANVAS_DRAWN = "x-studio-canvas";

export function markCanvasDrawn<T extends Record<string, unknown>>(prop: T): T {
  return { ...prop, [CANVAS_DRAWN]: true };
}

export function isCanvasDrawn(prop: unknown): boolean {
  return typeof prop === "object" && prop !== null && (prop as Record<string, unknown>)[CANVAS_DRAWN] === true;
}
