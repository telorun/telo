import { DEFAULT_CHART_THEME, type ChartTheme, type TextRequest } from "@telorun/visualization";
import { useLayoutEffect, useMemo, useState } from "react";
import { tokenProperty } from "../../contract/token-property.js";

/** What a chart is drawn with where it stands: the theme's colours as plain ones, and the font its words are written in. */
export interface ChartPaint {
  theme: ChartTheme;
  /** What the chart stands on. */
  surface: string;
  fontFamily: string;
}

/** Everything around a chart its layout depends on. */
export interface Surroundings {
  width: number;
  /** What the style sheet gives the frame, whatever height the chart then took of it. */
  height: number;
  paint: ChartPaint;
  /** Raised when a font arrives, since every width may then be another. */
  fonts: number;
}

/** What stands for a room nothing has laid out. */
const UNMEASURED = { width: 640, height: 260 };
const PALETTE = Array.from({ length: 8 }, (_, index) => `color.chart-${index + 1}`);
const SURROUNDING = ["color.surface", "color.text", "color.muted", "color.border"];
/** The design tokens a picture is painted in, read by no stylesheet. */
export const CHART_TOKENS: readonly string[] = [...PALETTE, ...SURROUNDING];
const DARK = "(prefers-color-scheme: dark)";

let pixel: CanvasRenderingContext2D | null | undefined;

/** A one-pixel canvas, which measures text and reads any colour a browser can draw; none where a document has no canvas. */
function canvas(): CanvasRenderingContext2D | null {
  if (pixel === undefined) {
    const element = document.createElement("canvas");
    element.width = element.height = 1;
    pixel = element.getContext("2d", { willReadFrequently: true }) ?? null;
  }
  return pixel;
}

/** A colour the browser computed, in whatever notation, as `#rrggbb`. */
function hexOf(color: string): string | undefined {
  const context = canvas();
  if (!context || color === "") return undefined;
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
  return alpha === 0 ? undefined : `#${[red, green, blue].map((part) => part!.toString(16).padStart(2, "0")).join("")}`;
}

function mixed(from: string, to: string, share: number): string {
  const part = (color: string, at: number) => Number.parseInt(color.slice(at, at + 2), 16);
  return `#${[1, 3, 5].map((at) => Math.round(part(from, at) + (part(to, at) - part(from, at)) * share).toString(16).padStart(2, "0")).join("")}`;
}

/** The theme's tokens as `element` stands under them, resolved to plain colours. */
function readPaint(element: HTMLElement): ChartPaint {
  const probe = document.createElement("span");
  probe.hidden = true;
  element.append(probe);
  const read = (token: string): string | undefined => {
    probe.style.color = "";
    probe.style.color = `var(${tokenProperty(token)}, transparent)`;
    return hexOf(getComputedStyle(probe).color);
  };
  const palette = PALETTE.map(read);
  const [surface, text, muted, border] = SURROUNDING.map(read);
  probe.remove();
  const { fontFamily, fontSize } = getComputedStyle(element);
  const whole = palette.every((color) => color !== undefined) && surface && text && muted && border;
  const size = Number.parseFloat(fontSize) || DEFAULT_CHART_THEME.fontSize;
  if (!whole) return { theme: { ...DEFAULT_CHART_THEME, fontSize: size }, surface: "#ffffff", fontFamily };
  const colors = palette as string[];
  return {
    surface: surface!,
    fontFamily,
    theme: {
      fontSize: size,
      palette: colors,
      sequential: [mixed(surface!, colors[0]!, 0.16), colors[0]!],
      diverging: [colors[1]!, mixed(surface!, muted!, 0.16), colors[0]!],
      // The two furthest apart in lightness, so a rise and a fall differ without their hue.
      rise: colors[2]!,
      fall: colors[5]!,
      text: text!,
      mutedText: muted!,
      axis: muted!,
      grid: border!,
    },
  };
}

/** How wide each text is in the chart's font; an average letter where nothing measures. */
export function widthsOf(texts: readonly TextRequest[], { theme, fontFamily }: ChartPaint): number[] {
  const context = canvas();
  return texts.map(({ text, weight }) => {
    if (!context) return Array.from(text).length * theme.fontSize * 0.56;
    context.font = `${weight} ${theme.fontSize}px ${fontFamily || "sans-serif"}`;
    return context.measureText(text).width;
  });
}

/** The height `element` has without the one the chart asked for. */
function offeredHeight(element: HTMLElement): number {
  const { height } = element.style;
  element.style.height = "";
  const offered = element.getBoundingClientRect().height;
  element.style.height = height;
  return offered;
}

/**
 * The room `frame` has and the theme it stands under, read before the first
 * draw and again whenever either changes, or the frame is another element, or
 * `exact`: whether the chart fills its frame rather than giving it a height.
 */
export function useSurroundings(frame: HTMLElement | null, exact: boolean): Surroundings | undefined {
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [paint, setPaint] = useState<ChartPaint>();
  const [fonts, setFonts] = useState(0);

  useLayoutEffect(() => {
    if (!frame) return;
    const resized = ({ width }: { width: number }) => {
      const next = { width: Math.floor(width) || UNMEASURED.width, height: Math.floor(offeredHeight(frame)) || UNMEASURED.height };
      // A frame out of sight has no room; it keeps what it was drawn for.
      setSize((held) => (held !== undefined && (width === 0 || (held.width === next.width && held.height === next.height)) ? held : next));
    };
    resized(frame.getBoundingClientRect());
    const observer = new ResizeObserver(([entry]) => resized(entry!.contentRect));
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame, exact]);

  useLayoutEffect(() => {
    if (!frame) return;
    const repaint = () => {
      const next = readPaint(frame);
      setPaint((held) => (JSON.stringify(held) === JSON.stringify(next) ? held : next));
    };
    repaint();
    const scheme = window.matchMedia?.(DARK);
    scheme?.addEventListener("change", repaint);
    // A theme switched by an attribute of the page repaints it as well.
    const switched = new MutationObserver(repaint);
    for (const root of [document.documentElement, document.body]) switched.observe(root, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
    const arrived = () => setFonts((count) => count + 1);
    document.fonts?.addEventListener("loadingdone", arrived);
    return () => {
      scheme?.removeEventListener("change", repaint);
      switched.disconnect();
      document.fonts?.removeEventListener("loadingdone", arrived);
    };
  }, [frame]);

  return useMemo(() => (size && paint ? { ...size, paint, fonts } : undefined), [size, paint, fonts]);
}
