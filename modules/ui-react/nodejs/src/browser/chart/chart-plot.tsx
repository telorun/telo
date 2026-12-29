import type { ChartScene } from "@telorun/visualization";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { useSay } from "../texts.js";
import { PressPoint, RADIUS, type PressActions, type Pressed } from "./chart-press.js";
import { saidOf } from "./chart-heading.js";
import { ChartReading, type ReadingStep } from "./chart-reading.js";
import { brushed, intervalOn, pressed, selectedData, selectedStretches, valueAt, zoomed, type Channel, type Stretch } from "./chart-selection.js";
import { widthsOf, type ChartPaint } from "./chart-surroundings.js";
import { ChartTooltip } from "./chart-tooltip.js";
import { hoveredInstant, onTimeAxis } from "./hovered-instant.js";
import { isDense, layersOf, MarksCanvas, type Fading } from "./scene-canvas.js";
import { Scene, type LegendControl } from "./scene-view.js";

/** A drag shorter than this many pixels is a press. */
const DRAG = 4;

const STEPS: Readonly<Record<string, ReadingStep>> = {
  ArrowRight: "next",
  ArrowLeft: "previous",
  ArrowDown: "group-next",
  ArrowUp: "group-previous",
  Home: "first",
  End: "last",
};

interface Position {
  x: number;
  y: number;
}

/** The datum being read, and whether the keyboard reads it: a pointer that leaves takes its own along. */
interface Read {
  datum: number;
  keyboard: boolean;
}

interface PlotProps {
  /** What the chart is called. */
  name?: string;
  scene: ChartScene;
  paint: ChartPaint;
  /** The parameters in force: those of the page's address, and those its forms start where it holds none. */
  params: URLSearchParams;
  hidden: readonly string[];
  onToggle(series: string): void;
  /** What a press writes. */
  onSelect(values: Readonly<Record<string, unknown>>): void;
  /** The two ends of a stretch, or null for each to leave them out. */
  onBrush(values: Readonly<Record<string, unknown>>): void;
  /** What opens where a datum leads; undefined for one that leads nowhere. Absent where nothing of the chart opens anything. */
  opening?(datum: number, naming: string): PressActions["open"];
  /** Called before anything is drawn outside the chart, which the whole screen would hide. */
  leaveFullScreen(): Promise<void>;
}

/** The datum of `scene` standing for what `read` stood for in `before`. */
function carried<T extends Read>(read: T | null, before: ChartScene, scene: ChartScene): T | null {
  if (read === null) return null;
  const was = before.data[read.datum]!;
  const datum = scene.data.findIndex((each) => each.overlay === was.overlay && each.series === was.series && each.rows.length === was.rows.length && each.rows.every((row, index) => row === was.rows[index]));
  return datum < 0 ? null : { ...read, datum };
}

/**
 * A laid out chart as a viewer uses it. The pointer or the arrow keys read a
 * datum, said by the readout; a press or Enter writes its selection or opens
 * where it leads, and asks which where it could do both; a drag, or the arrow
 * keys with Shift, marks a stretch of the axis brushed.
 */
export function ChartPlot({ name, scene, paint, params, hidden, onToggle, onSelect, onBrush, opening, leaveFullScreen }: PlotProps): ReactNode {
  const say = useSay();
  const me = useRef({});
  const picture = useRef<SVGSVGElement | null>(null);
  const begun = useRef<(Position & { panel: number }) | null>(null);
  const [drawn, setDrawn] = useState(scene);
  const [read, setRead] = useState<Read | null>(null);
  const [stretch, setStretch] = useState<Stretch | null>(null);
  // The press that ends a drag is none.
  const dragged = useRef(false);
  const [last, setLast] = useState<Read | null>(null);
  // Left while the datum the keyboard pressed last was read, which is read on when the focus comes back.
  const left = useRef(false);
  const [asked, setAsked] = useState<"menu" | "open" | null>(null);
  if (drawn !== scene) {
    setDrawn(scene);
    setRead(read?.keyboard ? carried(read, drawn, scene) : null);
    const still = carried(last, drawn, scene);
    setLast(still);
    if (still === null) setAsked(null);
    setStretch(null);
  }
  const reading = useMemo(() => new ChartReading(scene), [scene]);
  const datum = drawn === scene && read !== null ? scene.data[read.datum] : undefined;

  const { theme, fontFamily } = paint;
  const legend = useMemo<LegendControl>(() => {
    const entries = new Map(scene.legend.entries.map((entry) => [entry.series, entry]));
    return {
      label: (series) => entries.get(series)!.label,
      hidden: (series) => hidden.includes(series),
      toggle: onToggle,
      widthOf: (text) => widthsOf([{ text, weight: 400 }], paint)[0]!,
    };
  }, [scene, hidden, onToggle, paint]);
  const layers = useMemo(() => (isDense(scene.children) ? layersOf(scene.children) : undefined), [scene]);
  const selected = useMemo(() => selectedData(scene, params), [scene, params]);
  // What stands for no value to select, as a goal's line, is no other value.
  const fading = useMemo<Fading | undefined>(() => (selected === undefined ? undefined : { faded: (index) => !selected.has(index) && Object.keys(scene.data[index]!.selection).length > 0 }), [scene, selected]);
  const stretches = useMemo(() => scene.selections.flatMap((each) => (each.type === "interval" ? selectedStretches(scene, each, params) : [])), [scene, params]);

  // One instant is read on every time chart of the page at once.
  const timed = useMemo(() => onTimeAxis(scene), [scene]);
  const hovered = useSyncExternalStore(hoveredInstant.subscribe, hoveredInstant.current);
  const instant = useMemo(() => {
    if (!timed || datum === undefined) return null;
    const panel = scene.panels.findIndex(({ x, width, y, height }) => datum.x >= x - 1 && datum.x <= x + width + 1 && datum.y >= y - 1 && datum.y <= y + height + 1);
    return panel < 0 ? null : (valueAt(scene, panel, "x", datum.x) as string);
  }, [timed, datum, scene]);
  useEffect(() => hoveredInstant.read(me.current, instant), [instant]);
  useEffect(() => () => hoveredInstant.read(me.current, null), []);
  const cursors = !timed || hovered === null ? [] : scene.across("x", hovered.instant);

  const positionOf = (event: { clientX: number; clientY: number }): Position => {
    const box = picture.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const panelAt = ({ x, y }: Position) => scene.panels.findIndex((panel) => x >= panel.x && x <= panel.x + panel.width && y >= panel.y && y <= panel.y + panel.height);
  /** The axis a drag brushes: the one a selection names, or of two the one dragged along. */
  const brushedAxis = (from: Position, to: Position): Channel | undefined => {
    const along: Channel = Math.abs(to.x - from.x) >= Math.abs(to.y - from.y) ? "x" : "y";
    return (intervalOn(scene, along) ?? intervalOn(scene))?.channel;
  };
  const apply = (marked: Stretch) => {
    const values = brushed(scene, intervalOn(scene, marked.channel)!, marked);
    setStretch(null);
    if (values) onBrush(values);
  };
  /** What pressing a datum can do now. */
  const actionsOf = (index: number): PressActions => {
    const values = pressed(scene.data[index]!.selection, params);
    const open = opening?.(index, reading.said(index));
    return {
      ...(values === undefined ? {} : { select: { selected: Object.values(values).every((value) => value === null), run: () => onSelect(values) } }),
      ...(open === undefined ? {} : { open }),
    };
  };
  const press = async (index: number, keyboard: boolean) => {
    const { select, open } = actionsOf(index);
    if (open === undefined) return select?.run();
    setLast({ datum: index, keyboard });
    await leaveFullScreen();
    setAsked(select === undefined ? "open" : "menu");
  };
  const onLegend = (event: { target: EventTarget }) => (event.target as Element).closest('[data-telo-part="chart-legend-item"]') !== null;

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    dragged.current = false;
    if (event.button !== 0 || onLegend(event)) return;
    const at = positionOf(event);
    begun.current = { ...at, panel: panelAt(at) };
    if (begun.current.panel >= 0 && intervalOn(scene)) event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const at = positionOf(event);
    const from = begun.current;
    const channel = from && from.panel >= 0 ? (stretch?.channel ?? brushedAxis(from, at)) : undefined;
    if (from && channel && (stretch || Math.abs(at[channel] - from[channel]) >= DRAG)) {
      const { x, y, width, height } = scene.panels[from.panel]!;
      const [start, length] = channel === "x" ? [x, width] : [y, height];
      setStretch({ channel, panel: from.panel, from: from[channel], to: Math.min(start + length, Math.max(start, at[channel])) });
      setRead(null);
      return;
    }
    const meant = scene.pointer(at.x, at.y)?.datum ?? null;
    setRead((held) => (meant === null ? null : held?.datum === meant && !held.keyboard ? held : { datum: meant, keyboard: false }));
  };
  const onPointerUp = () => {
    begun.current = null;
    dragged.current = stretch !== null;
    if (stretch) apply(stretch);
  };
  // A click rather than the pointer let go: what a touch sends after it would land on a menu already open.
  const onClick = (event: MouseEvent<SVGSVGElement>) => {
    if (dragged.current || onLegend(event)) return;
    const { x, y } = positionOf(event);
    const meant = scene.pointer(x, y)?.datum;
    if (meant !== undefined && meant !== null) void press(meant, false);
  };
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
    const interval = stretch ? intervalOn(scene, stretch.channel) : intervalOn(scene);
    const step = STEPS[event.key];
    const at = datum ?? null;
    if (step !== undefined) {
      const next = reading.step(read?.datum ?? null, step);
      if (next === null) return;
      if (event.shiftKey && interval && at) {
        const to = scene.data[next]![interval.channel];
        const panel = stretch?.panel ?? Math.max(0, panelAt(at));
        setStretch({ channel: interval.channel, panel, from: stretch?.from ?? at[interval.channel], to });
      } else setStretch(null);
      setRead({ datum: next, keyboard: true });
    } else if (event.key === "Escape" && (read || stretch)) {
      left.current = false;
      setStretch(null);
      setRead(null);
    } else if (event.key === "Enter" || event.key === " ") {
      if (stretch) apply(stretch);
      else if (read) void press(read.datum, true);
    } else if (interval && ["+", "=", "-", "_"].includes(event.key)) {
      const area = scene.panels[0];
      const centre = at ?? (area && { x: area.x + area.width / 2, y: area.y + area.height / 2 });
      const values = centre && zoomed(scene, interval, stretches[0], event.key === "+" || event.key === "=" ? 0.5 : 2, centre);
      if (values) onBrush(values);
    } else return;
    event.preventDefault();
  };

  const band = (marked: Stretch) => {
    const panel = scene.panels[marked.panel]!;
    const [start, length] = [Math.min(marked.from, marked.to), Math.abs(marked.to - marked.from)];
    return marked.channel === "x" ? { ...panel, x: start, width: length } : { ...panel, y: start, height: length };
  };
  const size = { width: scene.width, height: scene.height, viewBox: `0 0 ${scene.width} ${scene.height}` };
  const chosen = read !== null && datum !== undefined && selected?.has(read.datum) === true;
  const describing = (index: number) => (chosen ? `${reading.said(index)}, ${say("chartSelected")}` : reading.said(index));
  const pressable = useMemo(() => read !== null && !read.keyboard && datum !== undefined && (Object.keys(datum.selection).length > 0 || opening?.(read.datum, "") !== undefined), [read?.datum, read?.keyboard, scene, opening]);
  const lastDatum = last === null ? undefined : scene.data[last.datum];
  const lastPressed: Pressed | null = last === null || lastDatum === undefined ? null : { x: lastDatum.x, y: lastDatum.y, name: reading.said(last.datum), ...actionsOf(last.datum) };
  const drawing = { fontSize: theme.fontSize, legend, fading };
  return (
    <>
      {layers && (
        <>
          <svg {...size} aria-hidden="true">
            <Scene nodes={layers.below} {...drawing} />
          </svg>
          <MarksCanvas marks={layers.marks} width={scene.width} height={scene.height} fontSize={theme.fontSize} fontFamily={fontFamily} fading={fading} />
        </>
      )}
      <svg
        data-telo-part="chart-picture"
        data-brushes={intervalOn(scene)?.channel}
        {...size}
        ref={picture}
        role="application"
        tabIndex={0}
        aria-label={saidOf(name, say("chartPlot", { count: scene.data.length }))}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onClick={onClick}
        style={pressable && !stretch ? { cursor: "pointer" } : undefined}
        onPointerCancel={() => {
          begun.current = null;
          setStretch(null);
        }}
        onPointerLeave={(event) => event.pointerType !== "touch" && setRead((held) => (held?.keyboard ? held : null))}
        onBlur={() => {
          if (read) left.current = read.keyboard && read.datum === last?.datum;
          setRead(null);
        }}
        onFocus={() => left.current && setRead(last)}
        onKeyDown={onKeyDown}
      >
        <Scene nodes={layers ? layers.above : scene.children} {...drawing} />
        {stretches.map((area, index) => (
          <rect key={index} data-telo-part="chart-brush" {...area} />
        ))}
        {stretch && <rect data-telo-part="chart-brush" {...band(stretch)} />}
        {cursors.map(({ from, to }, index) => (
          <line key={index} data-telo-part="chart-cursor" x1={from.x} y1={from.y} x2={to.x} y2={to.y} />
        ))}
        {datum && <circle data-telo-part="chart-focus" cx={datum.x} cy={datum.y} r={RADIUS} />}
      </svg>
      {read && datum && !stretch && <ChartTooltip reading={reading.tooltip(read.datum)} x={datum.x} y={datum.y} room={scene} noValue={say("chartNoValue")} />}
      {opening && (
        <PressPoint
          pressed={lastPressed}
          asked={asked}
          onDone={() => setAsked(null)}
          onReturn={() => picture.current?.focus()}
        />
      )}
      <span role="status">
        {read?.keyboard && datum ? describing(read.datum) : ""}
      </span>
    </>
  );
}
