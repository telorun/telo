import { autoUpdate } from "@floating-ui/react-dom";
import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

/** How near the viewport's edge a list may come. */
const MARGIN = 8;

/** The least of a list worth opening over its trigger; a shorter list shows whole. */
const USABLE_HEIGHT = 120;

/** Where a list stands, and how far it is scrolled, with an entry over its trigger. */
export interface AlignedBox {
  top: number;
  height: number;
  scroll: number;
}

/**
 * The box putting the middle of an entry at `target`, cut to the viewport and
 * scrolled by what is cut from its top. Nothing where the entry would not show
 * whole, or too little of the list would show.
 */
export function alignedBox(
  target: number,
  list: { height: number; entryMiddle: number; entryHeight: number },
  viewportHeight: number,
): AlignedBox | null {
  const first = MARGIN;
  const last = viewportHeight - MARGIN;
  if (target - list.entryHeight / 2 < first || target + list.entryHeight / 2 > last) return null;
  const whole = target - list.entryMiddle;
  const top = Math.max(whole, first);
  const height = Math.min(whole + list.height, last) - top;
  if (height < Math.min(list.height, USABLE_HEIGHT)) return null;
  return { top, height, scroll: top - whole };
}

interface Measured {
  height: number;
  entryMiddle: number;
  entryHeight: number;
  /** From the list's start edge to where its entries' text starts. */
  textStart: number;
  rightToLeft: boolean;
}

const startOf = (outer: DOMRect, inner: DOMRect, rightToLeft: boolean) => (rightToLeft ? outer.right - inner.right : inner.left - outer.left);

/** The list at its natural height, outside the animation it opens with. */
function measure(list: HTMLElement, entry: HTMLElement): Measured {
  list.style.animation = "none";
  list.style.maxHeight = "none";
  const rightToLeft = getComputedStyle(list).direction === "rtl";
  const box = list.getBoundingClientRect();
  const text = (entry.firstElementChild ?? entry).getBoundingClientRect();
  const entryHeight = entry.getBoundingClientRect().height;
  list.style.removeProperty("animation");
  list.style.removeProperty("max-height");
  return { height: box.height, entryMiddle: text.top + text.height / 2 - box.top, entryHeight, textStart: startOf(box, text, rightToLeft), rightToLeft };
}

/**
 * Where a list is placed so that one entry's text lies on its trigger's text.
 * `undefined` while it is not wanted or does not fit, and the list is placed
 * beside its trigger instead; once it did not fit it stays there.
 */
export function useAlignedPlacement(
  wanted: boolean,
  list: RefObject<HTMLElement | null>,
  trigger: HTMLElement | null,
  entryOf: () => HTMLElement | null,
): CSSProperties | undefined {
  const [placed, setPlaced] = useState<{ style: CSSProperties; scroll: number } | null>(null);
  const [fits, setFits] = useState(wanted);
  const scrolled = useRef(false);

  useLayoutEffect(() => {
    const floating = list.current;
    const text = trigger?.firstElementChild as HTMLElement | null | undefined;
    const entry = entryOf();
    if (!fits || !floating || !trigger) return;
    if (!text || !entry) return setFits(false);
    const { textStart, rightToLeft, ...measured } = measure(floating, entry);
    return autoUpdate(trigger, floating, () => {
      const at = text.getBoundingClientRect();
      const around = trigger.getBoundingClientRect();
      const viewport = document.documentElement;
      const box = alignedBox(at.top + at.height / 2, measured, viewport.clientHeight);
      if (!box) return setFits(false);
      // As wide as the trigger from where the list starts, so both end at one edge.
      const anchorWidth = `${around.width - startOf(around, at, rightToLeft) + textStart}px`;
      floating.style.setProperty("--ui-react-control-anchor-width", anchorWidth);
      const width = floating.offsetWidth;
      const start = rightToLeft ? at.right + textStart - width : at.left - textStart;
      const left = Math.max(MARGIN, Math.min(start, viewport.clientWidth - MARGIN - width));
      const style = {
        position: "fixed",
        top: box.top,
        left,
        overscrollBehavior: "contain",
        "--ui-react-control-anchor-width": anchorWidth,
        "--ui-react-control-available-height": `${box.height}px`,
        "--ui-react-control-origin": `${rightToLeft ? width - textStart : textStart}px ${measured.entryMiddle - box.scroll}px`,
      } as CSSProperties;
      setPlaced((held) => (held && JSON.stringify(held.style) === JSON.stringify(style) ? held : { style, scroll: box.scroll }));
    }, { elementResize: false });
    // Measured once, as the list opens.
  }, [fits, trigger]);

  // Scrolled once, at its height: from then on the scroll is the person's own.
  useLayoutEffect(() => {
    if (!placed || scrolled.current || !list.current) return;
    scrolled.current = true;
    list.current.scrollTop = placed.scroll;
  }, [placed]);

  return fits ? (placed?.style ?? { position: "fixed", top: 0, left: 0 }) : undefined;
}
