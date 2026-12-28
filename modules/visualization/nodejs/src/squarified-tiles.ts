/** Shares a rectangle out by amount, each part as near a square as the squarified treemap algorithm makes it. */

import type { Rectangle } from "./scene-geometry.js";

/** `amounts` from the largest down; where `total` is more than their sum, what is left over stays empty at the end. */
export function squarifiedTiles(amounts: readonly number[], total: number, area: Rectangle): Rectangle[] {
  const tiles: Rectangle[] = [];
  let { x, y, width, height } = area;
  let left = total;
  while (tiles.length < amounts.length) {
    const side = Math.min(width, height);
    if (!(side > 0) || !(left > 0)) {
      tiles.push({ x, y, width: 0, height: 0 });
      continue;
    }
    // Pixels an amount of one takes.
    const scale = (width * height) / left;
    const first = tiles.length;
    let end = first;
    let sum = 0;
    let worst = Number.POSITIVE_INFINITY;
    while (end < amounts.length) {
      const next = sum + amounts[end]!;
      const depth = (next * scale) / side;
      const ratio = Math.max(depth / ((amounts[end]! * scale) / depth), (amounts[first]! * scale) / depth / depth);
      if (ratio > worst) break;
      [worst, sum] = [ratio, next];
      end++;
    }
    const depth = (sum * scale) / side;
    let along = 0;
    for (let at = first; at < end; at++) {
      const length = (amounts[at]! * scale) / depth;
      tiles.push(width >= height ? { x, y: y + along, width: depth, height: length } : { x: x + along, y, width: length, height: depth });
      along += length;
    }
    if (width >= height) {
      x += depth;
      width -= depth;
    } else {
      y += depth;
      height -= depth;
    }
    left -= sum;
  }
  return tiles;
}
