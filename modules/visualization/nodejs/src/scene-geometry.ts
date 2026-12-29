/** Rounding, path data, and which point lies in what. */

import type { SceneRectangle } from "./scene-contract.js";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rectangle extends Point {
  readonly width: number;
  readonly height: number;
}

/** A hundredth of a pixel: finer than anyone sees, and coarser than platforms differ. */
export function rounded(value: number): number {
  const at = Math.round(value * 100) / 100;
  return at === 0 ? 0 : at;
}

export const point = (x: number, y: number): string => `${rounded(x)},${rounded(y)}`;

export function rectangle({ x, y, width, height }: Rectangle): SceneRectangle {
  const left = rounded(x);
  const top = rounded(y);
  // The far edge is rounded, not the length, so neighbours meet.
  return { type: "rectangle", x: left, y: top, width: rounded(rounded(x + width) - left), height: rounded(rounded(y + height) - top) };
}

export function dotPath(x: number, y: number, radius: number): string {
  const r = rounded(radius);
  return `M${point(x - radius, y)}a${r},${r} 0 1 0 ${rounded(2 * radius)},0a${r},${r} 0 1 0 ${rounded(-2 * radius)},0Z`;
}

export const segmentPath = (from: Point, to: Point): string => `M${point(from.x, from.y)}L${point(to.x, to.y)}`;

export function linePath(points: readonly Point[], closed = false): string {
  let d = "";
  for (let at = 0; at < points.length; at++) d += (at === 0 ? "M" : "L") + point(points[at]!.x, points[at]!.y);
  return closed ? `${d}Z` : d;
}

/** A point at an angle, clockwise from the top, around a centre. */
export const around = (center: Point, angle: number, radius: number): Point => ({
  x: center.x + Math.sin(angle) * radius,
  y: center.y - Math.cos(angle) * radius,
});

const TURN = 2 * Math.PI;

/** A stretch of a ring, a wedge where `inner` is 0. A whole turn is two circles. */
export function sectorPath(center: Point, inner: number, outer: number, from: number, to: number): string {
  if (to - from >= TURN - 1e-9) {
    const whole = dotPath(center.x, center.y, outer);
    if (inner <= 0) return whole;
    const r = rounded(inner);
    // Drawn the other way round, so it is left out of the filled area.
    return `${whole}M${point(center.x - inner, center.y)}a${r},${r} 0 1 1 ${rounded(2 * inner)},0a${r},${r} 0 1 1 ${rounded(-2 * inner)},0Z`;
  }
  const large = to - from > Math.PI ? 1 : 0;
  const start = around(center, from, outer);
  const end = around(center, to, outer);
  const r = rounded(outer);
  const arc = `M${point(start.x, start.y)}A${r},${r} 0 ${large} 1 ${point(end.x, end.y)}`;
  if (inner <= 0) return `${arc}L${point(center.x, center.y)}Z`;
  const back = around(center, to, inner);
  const home = around(center, from, inner);
  const i = rounded(inner);
  return `${arc}L${point(back.x, back.y)}A${i},${i} 0 ${large} 0 ${point(home.x, home.y)}Z`;
}

/** What a pointer has to be over to mean a datum. */
export type HitArea =
  | ({ readonly type: "rectangle" } & Rectangle)
  | { readonly type: "sector"; readonly center: Point; readonly inner: number; readonly outer: number; readonly from: number; readonly to: number }
  | { readonly type: "dot"; readonly x: number; readonly y: number; readonly radius: number }
  /** What an odd number of its rings hold, so one inside another is a hole. */
  | { readonly type: "outline"; readonly rings: readonly (readonly Point[])[]; readonly box: Rectangle };

export function covers(area: HitArea, x: number, y: number): boolean {
  switch (area.type) {
    case "rectangle":
      return x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height;
    case "dot":
      return (x - area.x) ** 2 + (y - area.y) ** 2 <= area.radius ** 2;
    case "outline": {
      const { box, rings } = area;
      if (x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.height) return false;
      return rings.reduce((inside, ring) => inside !== encloses(ring, x, y), false);
    }
    case "sector": {
      const { angle, radius } = polarOf(area.center, x, y);
      const turned = angle < area.from ? angle + TURN : angle;
      return radius >= area.inner && radius <= area.outer && turned >= area.from && turned <= area.to;
    }
  }
}

function encloses(ring: readonly Point[], x: number, y: number): boolean {
  let inside = false;
  for (let at = 0, before = ring.length - 1; at < ring.length; before = at++) {
    const [a, b] = [ring[at]!, ring[before]!];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** The smallest rectangle around the points of every ring. */
export function boxAround(rings: readonly (readonly Point[])[]): Rectangle {
  let [left, top, right, bottom] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const ring of rings) {
    for (const { x, y } of ring) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return right >= left ? { x: left, y: top, width: right - left, height: bottom - top } : { x: 0, y: 0, width: 0, height: 0 };
}

export const outlineHit = (rings: readonly (readonly Point[])[]): HitArea => ({ type: "outline", rings, box: boxAround(rings) });

/** The angle, clockwise from the top in [0, 2π), and the distance of a point from a centre. */
export function polarOf(center: Point, x: number, y: number): { angle: number; radius: number } {
  const across = x - center.x;
  const up = center.y - y;
  const angle = Math.atan2(across, up);
  return { angle: angle < 0 ? angle + TURN : angle, radius: Math.sqrt(across * across + up * up) };
}

