import { useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { styleAttribute, type Style } from "./bindings.js";
import { useClockSite } from "./clock-site.js";
import { evaluate, readsRoot, type Binding } from "./delegated.js";
import { useHost } from "./host.js";
import { anchorRef } from "./node-anchors.js";
import { RendererContext, RootsContext } from "./renderer-context.js";
import { extendRoots } from "./scope.js";
import { useSay, useText, type WireText } from "./texts.js";
import {
  extentOf,
  formatValue,
  hasValues,
  instantOf,
  instantsIn,
  labelsText,
  nearestInstant,
  niceTicks,
  rangeBetween,
  readoutTime,
  readSeries,
  runsOf,
  scaledAround,
  stacked as stackedSeries,
  tickFormat,
  valueAt,
  type SeriesFormat,
  type TimeRange,
} from "./time-series-model.js";
import { ValueError } from "./value-error.js";

/** The `time-series-chart` node of a page document: every member present. */
export interface TimeSeriesChartNodeSpec {
  series: Binding;
  label: Binding | null;
  from: Binding | null;
  to: Binding | null;
  mode: "line" | "area";
  stacked: boolean;
  format: SeriesFormat;
  unit: WireText | null;
  zoom: { from: string; to: string } | null;
  style?: Style;
  fill?: boolean;
}

const HEIGHT = 260;
const MARGIN = { left: 64, right: 12, top: 8, bottom: 28 };
const DEFAULT_WIDTH = 640;
/** The colours a series cycles through, named in the theme as `[data-series]`. */
const PALETTE = 8;
/** A drag shorter than this many pixels is a click, not a zoom. */
const DRAG_THRESHOLD = 4;

/** The range an instant binding holds, or `undefined` for an absent or unreadable one. */
function boundOf(binding: Binding | null, roots: Parameters<typeof evaluate>[1]): number | undefined | "failure" {
  if (binding === null) return undefined;
  const outcome = evaluate(binding, roots);
  if (outcome.kind === "failure") return "failure";
  return outcome.kind === "value" ? instantOf(outcome.value) : undefined;
}

/** The query parameters of an address search with the two zoom parameters set, or removed when `range` is none. */
function withZoom(search: string, names: { from: string; to: string }, range: TimeRange | null): string {
  const params = new URLSearchParams(search);
  params.delete(names.from);
  params.delete(names.to);
  if (range !== null) {
    params.set(names.from, new Date(range.from).toISOString());
    params.set(names.to, new Date(range.to).toISOString());
  }
  const written = params.toString();
  return written === "" ? "" : `?${written}`;
}

/**
 * A time series chart: lines or areas over a range, drawn as SVG. Dragging
 * across the plot zooms, a legend entry hides or shows its series, and the
 * pointer or the arrow keys read every shown series' value at one instant.
 * A value that is no finite number is a gap, never a point on the axis.
 */
export function TimeSeriesChart({ node }: { node: TimeSeriesChartNodeSpec }): ReactNode {
  const { lang, timeZone } = useContext(RendererContext);
  const roots = useContext(RootsContext);
  const say = useSay();
  const text = useText();
  const host = useHost();
  const clip = useId();
  const frame = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const [cursor, setCursor] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const [zoomedTo, setZoomedTo] = useState<TimeRange | null>(null);

  const read = evaluate(node.series, roots);
  const from = boundOf(node.from, roots);
  const to = boundOf(node.to, roots);
  useClockSite(
    [node.series, node.from, node.to].some((binding) => binding !== null && readsRoot(binding, "clock")),
    () => `${String(from)}/${String(to)}`,
  );
  const series = useMemo(() => (read.kind === "value" ? readSeries(read.value) : []), [read.kind === "value" ? read.value : undefined]);
  const names = series.map((each, index) => {
    if (node.label !== null) {
      const named = evaluate(node.label, extendRoots(roots, { series: each }));
      if (named.kind === "value" && named.value !== null && named.value !== "") return String(named.value);
    }
    return labelsText(each.labels) || say("chartSeriesUntitled", { number: index + 1 });
  });

  // A range the page gives is the chart's again whenever it changes: a zoom is the page's to keep.
  const given = `${String(from)}/${String(to)}`;
  useEffect(() => setZoomedTo(null), [given]);

  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.floor(entry.contentRect.width);
      if (next > 0) setWidth(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const part = { "data-telo-part": "time-series-chart", "data-mode": node.mode, "data-style": styleAttribute(node.style) };
  if (read.kind === "failure" || from === "failure" || to === "failure") return <ValueError />;

  const whole = extentOf(series);
  const own: TimeRange | undefined =
    whole === undefined && from === undefined && to === undefined
      ? undefined
      : { from: from ?? whole?.from ?? to ?? 0, to: to ?? whole?.to ?? from ?? 0 };
  const range = zoomedTo ?? own;
  const drawn = range !== undefined && range.to > range.from && hasValues(series, range);
  if (!drawn) {
    return (
      <div ref={anchorRef(node)} {...part}>
        <p data-telo-part="time-series-empty" role="status">
          {say("chartEmpty")}
        </p>
      </div>
    );
  }

  const unit = node.unit === null ? "" : ` ${text(node.unit)}`;
  const shown = series.map((each, index) => ({ each, index })).filter(({ index }) => !hidden.has(index));
  const plotted = node.stacked ? stackedSeries(shown.map(({ each }) => each)) : shown.map(({ each }) => each);
  const inRange = plotted.flatMap((each) => each.points.filter((point) => point.v !== null && point.t >= range.from && point.t <= range.to).map((point) => point.v as number));
  const base = node.mode === "area" ? 0 : Infinity;
  const lowest = Math.min(base, ...inRange);
  const highest = Math.max(node.mode === "area" ? 0 : -Infinity, ...inRange);
  const ticks = inRange.length === 0 ? [0, 1] : niceTicks(Math.min(lowest, highest), Math.max(lowest, highest));
  const [yMin, yMax] = [ticks[0], ticks[ticks.length - 1]];
  const scale = Math.max(Math.abs(yMin), Math.abs(yMax));

  const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right);
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const x = (at: number) => MARGIN.left + ((at - range.from) / (range.to - range.from)) * plotWidth;
  const y = (value: number) => MARGIN.top + (1 - (value - yMin) / (yMax - yMin)) * plotHeight;
  const timeText = tickFormat(range, lang, timeZone);
  const timeTicks = Array.from({ length: 5 }, (_, index) => range.from + ((range.to - range.from) * index) / 4);
  const instants = instantsIn(shown.map(({ each }) => each), range);

  const fractionOf = (event: { clientX: number }, element: SVGSVGElement): number => {
    const box = element.getBoundingClientRect();
    const at = ((event.clientX - box.left) / (box.width || width)) * width;
    return Math.min(1, Math.max(0, (at - MARGIN.left) / plotWidth));
  };
  const instantAt = (fraction: number) => range.from + fraction * (range.to - range.from);

  const zoomTo = (next: TimeRange | null) => {
    setZoomedTo(next);
    setCursor(null);
    if (node.zoom !== null) {
      const { path, search, hash } = host.location;
      host.navigate(path + withZoom(search, node.zoom, next) + hash, { replace: true });
    }
  };
  const canReset = zoomedTo !== null || (node.zoom !== null && new URLSearchParams(host.location.search).has(node.zoom.from));

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const fraction = fractionOf(event, event.currentTarget);
    if (drag !== null) setDrag({ a: drag.a, b: fraction });
    if (instants.length > 0) setCursor(nearestInstant(instants, instantAt(fraction)));
  };
  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    const fraction = fractionOf(event, event.currentTarget);
    setDrag({ a: fraction, b: fraction });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (drag === null) return;
    const fraction = fractionOf(event, event.currentTarget);
    setDrag(null);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (Math.abs(fraction - drag.a) * plotWidth < DRAG_THRESHOLD) return;
    const next = rangeBetween(range, drag.a, fraction);
    if (next !== undefined) zoomTo(next);
  };
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const index = cursor === null ? -1 : instants.indexOf(cursor);
    const move = (to: number) => {
      event.preventDefault();
      if (instants.length > 0) setCursor(instants[Math.min(instants.length - 1, Math.max(0, to))]);
    };
    const centre = cursor ?? (range.from + range.to) / 2;
    if (event.key === "ArrowRight") move(index + 1);
    else if (event.key === "ArrowLeft") move(index < 0 ? instants.length - 1 : index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(instants.length - 1);
    else if (event.key === "Escape") setCursor(null);
    else if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomTo(scaledAround(range, centre, 0.5, whole ?? range));
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      const wider = scaledAround(range, centre, 2, whole ?? range);
      zoomTo(own !== undefined && wider.from <= own.from && wider.to >= own.to ? null : wider);
    }
  };

  const toggle = (index: number) =>
    setHidden((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });

  const path = (run: { t: number; v: number }[], baseline: number | null): string => {
    const line = run.map((point, at) => `${at === 0 ? "M" : "L"}${x(point.t).toFixed(2)},${y(point.v).toFixed(2)}`).join("");
    if (baseline === null) return line;
    return `${line}L${x(run[run.length - 1].t).toFixed(2)},${y(baseline).toFixed(2)}L${x(run[0].t).toFixed(2)},${y(baseline).toFixed(2)}Z`;
  };
  /** Where an area starts: the axis, or for a stacked one the top of the series below it, instant by instant. */
  const floorOf = (position: number, at: number): number => {
    if (!node.stacked || position === 0) return Math.max(yMin, Math.min(0, yMax));
    return plotted[position - 1].points.find((point) => point.t === at)?.v ?? Math.max(yMin, Math.min(0, yMax));
  };
  const areaPath = (run: { t: number; v: number }[], position: number): string => {
    if (!node.stacked) return path(run, Math.max(yMin, Math.min(0, yMax)));
    const top = run.map((point, at) => `${at === 0 ? "M" : "L"}${x(point.t).toFixed(2)},${y(point.v).toFixed(2)}`).join("");
    const bottom = [...run].reverse().map((point) => `L${x(point.t).toFixed(2)},${y(floorOf(position, point.t)).toFixed(2)}`).join("");
    return `${top}${bottom}Z`;
  };

  return (
    <div ref={(element) => { frame.current = element; anchorRef(node)(element); }} {...part}>
      <div data-telo-part="time-series-legend" role="group" aria-label={say("chartSeries")}>
        {series.map((_, index) => (
          <button key={index} type="button" data-telo-part="time-series-legend-item" data-series={index % PALETTE} aria-pressed={!hidden.has(index)} onClick={() => toggle(index)}>
            {names[index]}
          </button>
        ))}
        {canReset && (
          <button type="button" data-telo-part="time-series-reset" onClick={() => zoomTo(null)}>
            {say("chartResetZoom")}
          </button>
        )}
      </div>
      <svg
        data-telo-part="time-series-plot"
        viewBox={`0 0 ${width} ${HEIGHT}`}
        width={width}
        height={HEIGHT}
        role="group"
        tabIndex={0}
        aria-label={say("chartPlot", { count: series.length })}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => drag === null && setCursor(null)}
        onKeyDown={onKeyDown}
      >
        <clipPath id={clip}>
          <rect x={MARGIN.left} y={MARGIN.top} width={plotWidth} height={plotHeight} />
        </clipPath>
        {ticks.map((tick) => (
          <g key={tick}>
            <line data-telo-part="time-series-grid" x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(tick)} y2={y(tick)} />
            <text data-telo-part="time-series-axis" x={MARGIN.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {formatValue(tick, node.format, lang, scale) + unit}
            </text>
          </g>
        ))}
        {timeTicks.map((at, index) => (
          <text key={at} data-telo-part="time-series-axis" x={x(at)} y={HEIGHT - 8} textAnchor={index === 0 ? "start" : index === timeTicks.length - 1 ? "end" : "middle"}>
            {timeText(at)}
          </text>
        ))}
        <g clipPath={`url(#${clip})`}>
          {shown.map(({ index }, position) =>
            runsOf(plotted[position].points).map((run, at) =>
              node.mode === "area" ? (
                <path key={`${index}.${at}`} data-telo-part="time-series-area" data-series={index % PALETTE} d={areaPath(run, position)} />
              ) : null,
            ),
          )}
          {shown.map(({ index }, position) =>
            runsOf(plotted[position].points).map((run, at) =>
              run.length === 1 ? (
                <circle key={`${index}.${at}`} data-telo-part="time-series-line" data-series={index % PALETTE} cx={x(run[0].t)} cy={y(run[0].v)} r={2.5} />
              ) : (
                <path key={`${index}.${at}`} data-telo-part="time-series-line" data-series={index % PALETTE} d={path(run, null)} fill="none" />
              ),
            ),
          )}
        </g>
        {cursor !== null && <line data-telo-part="time-series-cursor" x1={x(cursor)} x2={x(cursor)} y1={MARGIN.top} y2={MARGIN.top + plotHeight} />}
        {drag !== null && (
          <rect data-telo-part="time-series-selection" x={MARGIN.left + Math.min(drag.a, drag.b) * plotWidth} y={MARGIN.top} width={Math.abs(drag.b - drag.a) * plotWidth} height={plotHeight} />
        )}
      </svg>
      {cursor !== null && (
        <div data-telo-part="time-series-readout" role="group" aria-label={say("chartReadout")} aria-live="polite">
          <time data-telo-part="time-series-readout-time" dateTime={new Date(cursor).toISOString()}>
            {readoutTime(cursor, lang, timeZone)}
          </time>
          {shown.map(({ each, index }) => {
            const value = valueAt(each, cursor);
            return (
              <div key={index} data-telo-part="time-series-readout-item" data-series={index % PALETTE}>
                <span>{names[index]}</span>
                <span>{value === null ? say("chartNoValue") : formatValue(value, node.format, lang) + unit}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
