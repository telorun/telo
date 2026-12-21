import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { LOCAL_KEYS } from "../../../storage-keys";

export const DETAIL_PANEL_MIN_WIDTH = 320;
/** Horizontal space the canvas keeps while the panel is dragged wider. */
const MIN_CONTENT_WIDTH = 360;

/** What the hook measures of the panel's box and the row holding it; any element is one. */
export interface MeasuredBox {
  getBoundingClientRect(): { width: number };
  parentElement: { getBoundingClientRect(): { width: number } } | null;
}

function load(): number | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_KEYS.detailPanelWidth);
    const width = raw === null ? NaN : Number(raw);
    return Number.isFinite(width) ? Math.max(DETAIL_PANEL_MIN_WIDTH, width) : null;
  } catch (error) {
    console.warn("Could not read the detail panel's width", error);
    return null;
  }
}

function store(width: number | null) {
  try {
    if (width === null) window.localStorage.removeItem(LOCAL_KEYS.detailPanelWidth);
    else window.localStorage.setItem(LOCAL_KEYS.detailPanelWidth, String(Math.round(width)));
  } catch (error) {
    console.warn("Could not store the detail panel's width", error);
  }
}

/**
 * The width of the topology's detail panel: `null` while it keeps its natural one,
 * a pixel width once dragged. The in-flight width stays in this hook and is stored
 * once, when the drag ends.
 */
export function useDetailPanelWidth(frame: React.RefObject<MeasuredBox | null>) {
  const [width, setWidth] = useState<number | null>(load);
  const [draft, setDraft] = useState<number | null>(null);
  const draftRef = useRef<number | null>(null);
  const dragFrom = useRef<{ x: number; width: number } | null>(null);

  const onMove = useCallback(
    (event: PointerEvent) => {
      const from = dragFrom.current;
      if (!from) return;
      // The handle is on the panel's left edge, so dragging left grows it.
      const row = frame.current?.parentElement?.getBoundingClientRect().width;
      const max = row ? Math.max(DETAIL_PANEL_MIN_WIDTH, row - MIN_CONTENT_WIDTH) : Infinity;
      const next = Math.min(max, Math.max(DETAIL_PANEL_MIN_WIDTH, from.width + (from.x - event.clientX)));
      draftRef.current = next;
      setDraft(next);
    },
    [frame],
  );

  const endRef = useRef<() => void>(() => undefined);
  // Removed by the identity it was added with, which the render-built `end` is not.
  const onUp = useCallback(() => endRef.current(), []);
  const end = useCallback(() => {
    const from = dragFrom.current;
    dragFrom.current = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    if (!from) return;
    const next = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (next !== null) {
      setWidth(next);
      store(next);
    }
  }, [onMove, onUp]);
  endRef.current = end;

  const startDrag = useCallback(
    (event: ReactPointerEvent) => {
      const current = frame.current?.getBoundingClientRect().width;
      if (!current) return;
      event.preventDefault();
      dragFrom.current = { x: event.clientX, width: current };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      // A touch drag the browser takes over ends here, with no pointerup.
      window.addEventListener("pointercancel", onUp);
    },
    [frame, onMove, onUp],
  );

  const reset = useCallback(() => {
    setWidth(null);
    store(null);
  }, []);

  // A drag outlives its component otherwise.
  useEffect(() => () => endRef.current(), []);

  return { width: draft ?? width, startDrag, reset };
}
