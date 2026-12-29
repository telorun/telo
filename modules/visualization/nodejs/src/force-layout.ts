/**
 * Places linked things near each other: every two push apart, every link pulls together, and all
 * are drawn to the middle, a set number of times and each time a shorter way. The start comes from
 * the order of the things. Only sums, products, quotients and square roots, which every platform
 * rounds alike, so one list of links has one picture.
 */

export interface PulledLink {
  readonly source: number;
  readonly target: number;
  /** From 0 to 1. */
  readonly strength: number;
}

/** Times everything moves; fewer past 500 things, since each time costs the square of their number. */
const stepsFor = (count: number): number => Math.max(40, Math.min(120, Math.floor(60000 / Math.max(1, count))));
/** Fractions of these multiples cover a square evenly, however many are taken. */
const ACROSS = 0.7548776662466927;
const DOWN = 0.5698402909980532;
const MIDDLE = 1;
/** Keeps two at one place from pushing without end. */
const SOFT = 0.01;

/** The places, around zero; the distance a lone link settles at is about 1. */
export function layoutForces(count: number, links: readonly PulledLink[]): { readonly x: Float64Array; readonly y: Float64Array } {
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const width = Math.sqrt(count);
  for (let at = 0; at < count; at++) {
    const [across, down] = [0.5 + at * ACROSS, 0.5 + at * DOWN];
    x[at] = (across - Math.floor(across) - 0.5) * width;
    y[at] = (down - Math.floor(down) - 0.5) * width;
  }
  const moveX = new Float64Array(count);
  const moveY = new Float64Array(count);
  const steps = stepsFor(count);
  for (let step = 0; step < steps; step++) {
    moveX.fill(0);
    moveY.fill(0);
    for (let a = 0; a < count; a++) {
      const [ax, ay] = [x[a]!, y[a]!];
      let [sumX, sumY] = [moveX[a]!, moveY[a]!];
      for (let b = a + 1; b < count; b++) {
        const dx = ax - x[b]!;
        const dy = ay - y[b]!;
        const push = 1 / (dx * dx + dy * dy + SOFT);
        sumX += dx * push;
        sumY += dy * push;
        moveX[b] = moveX[b]! - dx * push;
        moveY[b] = moveY[b]! - dy * push;
      }
      moveX[a] = sumX - ax * MIDDLE;
      moveY[a] = sumY - ay * MIDDLE;
    }
    for (const { source, target, strength } of links) {
      const dx = x[target]! - x[source]!;
      const dy = y[target]! - y[source]!;
      const pull = Math.sqrt(dx * dx + dy * dy) * (0.5 + strength);
      moveX[source] = moveX[source]! + dx * pull;
      moveY[source] = moveY[source]! + dy * pull;
      moveX[target] = moveX[target]! - dx * pull;
      moveY[target] = moveY[target]! - dy * pull;
    }
    const furthest = (width * 0.2 * (steps - step)) / steps;
    for (let at = 0; at < count; at++) {
      const [dx, dy] = [moveX[at]!, moveY[at]!];
      const length = Math.sqrt(dx * dx + dy * dy);
      const share = length > furthest ? furthest / length : 1;
      x[at] = x[at]! + dx * share * 0.5;
      y[at] = y[at]! + dy * share * 0.5;
    }
  }
  return { x, y };
}
