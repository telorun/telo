/** On a map: `x` is a longitude and `y` a latitude, both in degrees, laid flat by a projection fitted to what is drawn. */

import { geoEqualEarth, geoEquirectangular, geoMercator, geoNaturalEarth1, geoPath, type GeoPermissibleObjects, type GeoProjection } from "d3-geo";
import { panelGrid, headingRoom, type ChartFrame } from "./chart-frame.js";
import type { Declared } from "./chart-input.js";
import { onAntimeridian, type GeographicOutline, type GeographicOutlines, type Position } from "./geographic-outlines.js";
import type { ArrangedPlot, CoordinateSystem, DrawnOutline, PanelSpace, PlacedShape, PlotAxes } from "./plot-space.js";
import type { Span } from "./position-axis.js";
import type { SceneNode, ScenePaint } from "./scene-contract.js";
import { boxAround, dotPath, linePath, outlineHit, rounded, type HitArea, type Point, type Rectangle } from "./scene-geometry.js";

const PROJECTIONS: Readonly<Record<string, () => GeoProjection>> = {
  mercator: geoMercator,
  "equal-earth": geoEqualEarth,
  equirectangular: geoEquirectangular,
  "natural-earth": geoNaturalEarth1,
};

/** Of what is drawn; what is left out is finer than a pixel shows. */
const FINEST = 0.4;
/** An outline too small to see is drawn as a dot. */
const SMALLEST = 1.5;
/** Where a map leaves out this much of the globe, its middle is turned to face the reader. */
const EMPTY = 90;
const STEP = 2.5;
const REACH = 4;
/** Around a map of points alone, as a part of its shorter side. */
const CLEAR = 0.1;

const mutable = (positions: readonly Position[]): [number, number][] => positions as unknown as [number, number][];

/** Follows a projected geometry, keeping its points in lists of their own. */
class Follower {
  readonly lines: Point[][] = [];
  beginPath(): void {}
  arc(): void {}
  closePath(): void {}
  moveTo(x: number, y: number): void {
    this.lines.push([{ x: rounded(x), y: rounded(y) }]);
  }
  lineTo(x: number, y: number): void {
    const line = this.lines.at(-1)!;
    const at = { x: rounded(x), y: rounded(y) };
    const before = line.at(-1)!;
    if (Math.abs(at.x - before.x) < FINEST && Math.abs(at.y - before.y) < FINEST) return;
    const earlier = line.at(-2);
    // Straight on along a parallel or a meridian of a rectangular map.
    if (earlier !== undefined && ((earlier.x === before.x && before.x === at.x && before.y > earlier.y === at.y > before.y) || (earlier.y === before.y && before.y === at.y && before.x > earlier.x === at.x > before.x))) line.pop();
    line.push(at);
  }
}

function along(from: Position, to: Position): Position[] {
  const parts = Math.max(1, Math.ceil(Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1])) / STEP));
  return Array.from({ length: parts + 1 }, (_, part): Position => [from[0] + ((to[0] - from[0]) * part) / parts, from[1] + ((to[1] - from[1]) * part) / parts]);
}

interface ProjectedOutline {
  readonly edge: Point[][];
  /** Where that is not all of its edge. */
  readonly border: Point[][] | undefined;
}

class MapPanel implements PanelSpace {
  readonly round = undefined;

  constructor(
    readonly area: Rectangle,
    /** Fitted to a panel whose corner is at 0,0. */
    private readonly projection: GeoProjection | undefined,
    private readonly axes: PlotAxes,
    /** What the panels share: an outline projected once is drawn in each. */
    private readonly projected: Map<GeographicOutline, ProjectedOutline>,
  ) {}

  private place(position: Position): Point | undefined {
    const at = this.projection?.([position[0], position[1]]);
    return at && Number.isFinite(at[0]) && Number.isFinite(at[1]) ? { x: this.area.x + at[0], y: this.area.y + at[1] } : undefined;
  }

  /** The lines of a geometry in a panel whose corner is at 0,0. */
  private projectedLines(object: GeoPermissibleObjects): Point[][] {
    if (this.projection === undefined) return [];
    const follower = new Follower();
    geoPath(this.projection, follower)(object);
    return follower.lines;
  }

  private placed(lines: readonly (readonly Point[])[]): Point[][] {
    return lines.map((line) => line.map(({ x, y }) => ({ x: rounded(this.area.x + x), y: rounded(this.area.y + y) })));
  }

  private follow(object: GeoPermissibleObjects): Point[][] {
    return this.placed(this.projectedLines(object));
  }

  private degrees({ x, y }: Point): Position {
    return [this.axes.x?.invert(x) ?? 0, this.axes.y?.invert(y) ?? 0];
  }

  point(x: number, y: number): Point {
    return this.place(this.degrees({ x, y })) ?? { x: this.area.x, y: this.area.y };
  }

  private follows(positions: readonly Position[]): string {
    return this.follow({ type: "LineString", coordinates: mutable(positions) }).filter((line) => line.length > 1).map((line) => linePath(line)).join("");
  }

  private filled(corners: readonly Position[]): Point[][] {
    // Around whatever these corners hold, whichever way they were given.
    const [left, right] = [[...corners], [...corners].reverse()].map((ring) => this.follow({ type: "Polygon", coordinates: [mutable(ring)] }));
    const size = (rings: readonly Point[][]): number => rings.reduce((sum, ring) => sum + ring.length, 0);
    return size(left!) <= size(right!) ? left! : right!;
  }

  block(x: Span, y: Span, paint: ScenePaint, value: { readonly axis: "x" | "y"; readonly position: number }): PlacedShape {
    const corners = [
      { x: x.from, y: y.from },
      { x: x.from, y: y.to },
      { x: x.to, y: y.to },
      { x: x.to, y: y.from },
      { x: x.from, y: y.from },
    ].map((corner) => this.degrees(corner));
    const rings = this.filled(corners.slice(1).flatMap((corner, index) => along(corners[index]!, corner).slice(index === 0 ? 0 : 1)));
    const anchor = value.axis === "x" ? this.point(value.position, (y.from + y.to) / 2) : this.point((x.from + x.to) / 2, value.position);
    return { node: { type: "path", d: rings.map((ring) => linePath(ring, true)).join(""), ...paint }, hit: outlineHit(rings), anchor };
  }

  line(points: readonly Point[]): string {
    return this.follows(points.map((at) => this.degrees(at)));
  }

  between(top: readonly Point[], bottom: readonly Point[]): string {
    const ring = [...top, ...[...bottom].reverse()].map((at) => this.degrees(at));
    return this.filled([...ring, ring[0]!]).map((line) => linePath(line, true)).join("");
  }

  across(axis: "x" | "y", position: number): { d: string; from: Point; to: Point; hit: HitArea } {
    const [low, high] = this.ends(axis);
    const at = (other: number): Position => (axis === "x" ? [this.axes.x!.invert(position)!, other] : [other, this.axes.y!.invert(position)!]);
    const line = along(at(low), at(high));
    const [from, to] = [this.place(line[0]!), this.place(line.at(-1)!)].map((end) => end ?? { x: this.area.x, y: this.area.y }) as [Point, Point];
    const lines = this.follow({ type: "LineString", coordinates: mutable(line) });
    const strips = lines.map((points) => [...points.map(({ x, y }) => ({ x: x - REACH, y: y - REACH })), ...[...points].reverse().map(({ x, y }) => ({ x: x + REACH, y: y + REACH }))]);
    return { d: lines.map((points) => linePath(points)).join(""), from, to, hit: outlineHit(strips) };
  }

  private ends(axis: "x" | "y"): readonly [number, number] {
    const other = axis === "x" ? this.axes.y : this.axes.x;
    return other === undefined || other.categorical || other.empty ? (axis === "x" ? [-80, 80] : [-180, 180]) : (other as { domain: readonly [number, number] }).domain;
  }

  positions(x: number, y: number): Point | null {
    const at = { x: x - this.area.x, y: y - this.area.y };
    if (at.x < 0 || at.y < 0 || at.x > this.area.width || at.y > this.area.height) return null;
    const degrees = this.projection?.invert?.([at.x, at.y]);
    if (!degrees) return at;
    const read = (axis: PlotAxes["x"], coordinate: number): number => (axis === undefined || axis.empty ? 0 : axis.position(coordinate));
    return { x: read(this.axes.x, degrees[0]), y: read(this.axes.y, degrees[1]) };
  }

  private linesOf(outline: GeographicOutline): ProjectedOutline {
    let lines = this.projected.get(outline);
    if (lines === undefined) {
      const { polygons, cut } = outline;
      const edge = this.projectedLines({ type: "MultiPolygon", coordinates: polygons.map((polygon) => polygon.map(mutable)) });
      // Turned, the map shows the cut in the middle of the shape, where it is no border.
      const border = cut && edge.some((ring) => ring.length > 2) && this.projection!.rotate()[0] !== 0 ? this.projectedLines({ type: "MultiLineString", coordinates: polygons.flat().flatMap(bordersOf).map(mutable) }) : undefined;
      this.projected.set(outline, (lines = { edge, border }));
    }
    return lines;
  }

  outline(outline: GeographicOutline): DrawnOutline {
    const lines = this.linesOf(outline);
    const all = this.placed(lines.edge);
    const rings = all.filter((ring) => ring.length > 2);
    if (rings.length === 0) {
      const [at] = all[0] ?? [];
      if (at === undefined) return { d: "", border: undefined, hit: outlineHit([]), anchor: { x: this.area.x, y: this.area.y } };
      return { d: dotPath(at.x, at.y, SMALLEST), border: undefined, hit: { type: "dot", ...at, radius: REACH }, anchor: at };
    }
    const border = lines.border && this.placed(lines.border).filter((line) => line.length > 1).map((line) => linePath(line)).join("");
    return { d: rings.map((ring) => linePath(ring, true)).join(""), border, hit: outlineHit(rings), anchor: middleOf(rings) };
  }
}

/** The stretches of a ring that do not run along the antimeridian. */
function bordersOf(ring: readonly Position[]): Position[][] {
  const lines: Position[][] = [[]];
  ring.forEach((position, index) => {
    if (index > 0 && onAntimeridian(position) && onAntimeridian(ring[index - 1]!)) lines.push([]);
    lines.at(-1)!.push(position);
  });
  return lines.filter((line) => line.length > 1);
}

/** The middle of the largest ring, weighed by its area. */
function middleOf(rings: readonly (readonly Point[])[]): Point {
  let [most, middle] = [0, { x: 0, y: 0 }];
  for (const ring of rings) {
    let [twice, x, y] = [0, 0, 0];
    const [origin] = ring as [Point];
    for (let at = 0; at < ring.length; at++) {
      const [a, b] = [ring[at]!, ring[(at + 1) % ring.length]!];
      const cross = (a.x - origin.x) * (b.y - origin.y) - (b.x - origin.x) * (a.y - origin.y);
      twice += cross;
      x += (a.x + b.x - 2 * origin.x) * cross;
      y += (a.y + b.y - 2 * origin.y) * cross;
    }
    if (Math.abs(twice) <= most) continue;
    most = Math.abs(twice);
    middle = { x: rounded(origin.x + x / (3 * twice)), y: rounded(origin.y + y / (3 * twice)) };
  }
  if (most > 0) return middle;
  const box = boxAround(rings);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** The longitude to face the reader: that of the globe's own middle, or of what is drawn where it stands around a wide gap. */
function facing(longitudes: readonly number[]): number {
  const whole = [...new Set(longitudes.map((longitude) => ((Math.round(longitude) % 360) + 360) % 360))].sort((a, b) => a - b);
  let [widest, after] = [0, 0];
  whole.forEach((longitude, index) => {
    const before = index === 0 ? whole.at(-1)! - 360 : whole[index - 1]!;
    if (longitude - before > widest) [widest, after] = [longitude - before, longitude];
  });
  if (widest < EMPTY) return 0;
  const middle = after + (360 - widest) / 2;
  return middle > 180 ? middle - 360 : middle;
}

export function geographicCoordinates(declared: Declared): CoordinateSystem {
  const projection = PROJECTIONS[(declared.projection as string | undefined) ?? "mercator"];
  if (projection === undefined) throw new RangeError(`the chart engine has no projection ${String(declared.projection)}`);
  return {
    // As far as an outline of a map may reach.
    degrees: { x: 360, y: 90 },
    // Longitudes and latitudes are read off the map, not off an axis.
    tickCounts: () => ({ x: 0, y: 0 }),

    arrange(frame: ChartFrame): ArrangedPlot {
      const { area, axes } = frame;
      const headings = headingRoom(frame);
      const grid = panelGrid(frame, { x: area.x, y: area.y + headings.top, width: Math.max(0, area.width - headings.right), height: Math.max(0, area.height - headings.top) });
      // As fine as the globe is round: a position keeps its degrees through the axis.
      axes.x?.place(0, 360);
      axes.y?.place(0, 180);
      const [first] = grid.areas as [Rectangle];
      const drawn = fitted(projection(), first, frame.outlines, axes);
      const projected = new Map<GeographicOutline, ProjectedOutline>();
      return {
        panels: grid.areas.map((panel) => new MapPanel(panel, drawn, axes, projected)),
        behind: [],
        front: grid.headings.map((heading): SceneNode => ({ type: "group", part: "facet", children: [heading] })),
      };
    },
  };
}

function fitted(projection: GeoProjection, { width, height }: Rectangle, outlines: readonly GeographicOutlines[], axes: PlotAxes): GeoProjection | undefined {
  const polygons = outlines.flatMap((set) => [...set.values()].flatMap((outline) => outline.polygons));
  const corners: Position[] = [];
  if (axes.x && axes.y && !axes.x.categorical && !axes.y.categorical && !axes.x.empty && !axes.y.empty) {
    const [west, east] = (axes.x as { domain: readonly [number, number] }).domain;
    const [south, north] = (axes.y as { domain: readonly [number, number] }).domain;
    const [low, high] = [Math.max(-90, south), Math.min(90, north)];
    for (const latitude of [low, high]) for (const position of along([west, latitude], [east, latitude])) corners.push(position);
  }
  if ((polygons.length === 0 && corners.length === 0) || width <= 0 || height <= 0) return undefined;
  const longitudes = [...polygons.flatMap((polygon) => polygon.flatMap((ring) => ring.map(([longitude]) => longitude))), ...corners.map(([longitude]) => longitude)];
  // No point is added as the projection bends a line: whether one is would hang on the last digit of a sine.
  projection.precision(0).rotate([-facing(longitudes), 0]);
  // Outlines fill the place they are given; points have words around them.
  const clear = polygons.length > 0 ? 0 : Math.min(width, height) * CLEAR;
  projection.fitExtent([[clear, clear], [width - clear, height - clear]], {
    type: "GeometryCollection",
    geometries: [
      { type: "MultiPolygon", coordinates: polygons.map((polygon) => polygon.map(mutable)) },
      { type: "MultiPoint", coordinates: mutable(corners) },
    ],
  });
  return projection;
}
