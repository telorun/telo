/**
 * React Flow listens for Space (pan), Delete / Backspace, Shift, Ctrl / Meta
 * on `document` / `window` and prevents the default of each, skipping only
 * INPUT / SELECT / TEXTAREA, `contenteditable` and `.nokey` descendants — so a
 * Monaco editor (a plain div) loses its spaces and a Backspace deletes the
 * selected node. Its key target is not configurable.
 *
 * Instead of listing the places that must be exempt (and forgetting the next
 * panel), the exemption is inverted: a capture-phase listener runs before every
 * React Flow handler and keeps `nokey` on `<body>` unless the key came from
 * inside a registered canvas (or from nothing at all — no focus). Any region
 * added to the app is therefore exempt by default.
 */

const canvases = new Set<HTMLElement>();
const KEY_EVENTS = ["keydown", "keyup"] as const;

function confine(event: Event): void {
  const origin = (event.composedPath?.()[0] ?? event.target) as Node | null;
  const body = document.body;
  const outside =
    origin instanceof Node &&
    origin !== body &&
    origin !== document.documentElement &&
    origin !== document &&
    ![...canvases].some((canvas) => canvas.contains(origin));
  body.classList.toggle("nokey", outside);
}

/** Makes `canvas` the only place React Flow's keys act; returns the release. */
export function confineFlowKeysTo(canvas: HTMLElement): () => void {
  if (canvases.size === 0) {
    for (const type of KEY_EVENTS) window.addEventListener(type, confine, true);
  }
  canvases.add(canvas);
  return () => {
    canvases.delete(canvas);
    if (canvases.size === 0) {
      for (const type of KEY_EVENTS) window.removeEventListener(type, confine, true);
      document.body.classList.remove("nokey");
    }
  };
}
