/**
 * Places things in columns by how far along the flow they are, and their links as bands between
 * them. Each column is put in order by where its bands come from and go to, a set number of times.
 * Only sums, products and quotients, so every platform places them alike.
 */

import { added } from "./chart-failure.js";

export interface FlowLink {
  readonly source: number;
  readonly target: number;
  readonly amount: number;
}

export interface FlowPlace {
  readonly column: number;
  readonly y: number;
  readonly height: number;
}

export interface FlowLayout {
  readonly columns: number;
  readonly places: readonly FlowPlace[];
  /** Per link: the tops of its band at both ends, and its width. */
  readonly bands: readonly { readonly from: number; readonly to: number; readonly width: number }[];
}

const SWEEPS = 12;

/** The column of each thing: past everything it is reached from, a link back to an earlier thing aside; the last ones all in the last. */
function columnsOf(count: number, links: readonly FlowLink[]): number[] {
  const out = Array.from({ length: count }, (): number[] => []);
  for (const { source, target } of links) out[source]!.push(target);
  const state = new Uint8Array(count);
  const forward = Array.from({ length: count }, (): number[] => []);
  const order: number[] = [];
  const entered = new Uint8Array(count);
  for (const { target } of links) entered[target] = 1;
  const starts = [...Array(count).keys()].sort((a, b) => entered[a]! - entered[b]! || a - b);
  for (const start of starts) {
    if (state[start] !== 0) continue;
    // By hand rather than by calls, which a long chain of things would run out of.
    const path = [{ thing: start, next: 0 }];
    state[start] = 1;
    while (path.length > 0) {
      const at = path.at(-1)!;
      const to = out[at.thing]![at.next++];
      if (to === undefined) {
        state[at.thing] = 2;
        order.push(at.thing);
        path.pop();
      } else if (state[to] !== 1) {
        forward[at.thing]!.push(to);
        if (state[to] === 0) {
          state[to] = 1;
          path.push({ thing: to, next: 0 });
        }
      }
    }
  }
  const columns = new Array<number>(count).fill(0);
  for (const thing of order.reverse()) for (const to of forward[thing]!) columns[to] = Math.max(columns[to]!, columns[thing]! + 1);
  const last = columns.reduce((most, column) => Math.max(most, column), 0);
  return columns.map((column, thing) => (forward[thing]!.length === 0 && entered[thing] === 1 ? last : column));
}

export function layoutFlow(count: number, links: readonly FlowLink[], height: number, gap: number): FlowLayout {
  const columns = columnsOf(count, links);
  const incoming = Array.from({ length: count }, (): number[] => []);
  const outgoing = Array.from({ length: count }, (): number[] => []);
  links.forEach(({ source, target }, index) => {
    outgoing[source]!.push(index);
    incoming[target]!.push(index);
  });
  const sum = (indices: readonly number[]): number => indices.reduce((total, index) => total + links[index]!.amount, 0);
  const amounts = columns.map((_, thing) => Math.max(sum(incoming[thing]!), sum(outgoing[thing]!)));
  const stacks: number[][] = [];
  columns.forEach((column, thing) => (stacks[column] ??= []).push(thing));

  const fullest = stacks.reduce((most, stack) => Math.max(most, stack.length), 0);
  const between = Math.min(gap, height / 2 / Math.max(1, fullest - 1));
  const scale = stacks.reduce((least, stack) => {
    const total = stack.reduce((all, thing) => added(all, amounts[thing]!, "value", "proportional"), 0);
    return total > 0 ? Math.min(least, (height - between * (stack.length - 1)) / total) : least;
  }, Number.POSITIVE_INFINITY);
  const sizes = amounts.map((amount) => (Number.isFinite(scale) ? amount * scale : 0));
  const tops = new Array<number>(count).fill(0);

  /** Apart from each other from the top down, then back up where that runs out of the bottom. */
  const settle = (stack: readonly number[]): void => {
    let least = 0;
    for (const thing of stack) {
      tops[thing] = Math.max(tops[thing]!, least);
      least = tops[thing]! + sizes[thing]! + between;
    }
    let most = height;
    for (const thing of [...stack].reverse()) {
      tops[thing] = Math.min(tops[thing]!, most - sizes[thing]!);
      most = tops[thing]! - between;
    }
  };
  for (const stack of stacks) {
    const used = stack.reduce((all, thing) => all + sizes[thing]! + between, -between);
    let y = (height - used) / 2;
    for (const thing of stack) {
      tops[thing] = y;
      y += sizes[thing]! + between;
    }
  }
  const middle = (thing: number): number => tops[thing]! + sizes[thing]! / 2;
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    const forth = sweep % 2 === 0;
    const beside = forth ? incoming : outgoing;
    for (const stack of forth ? stacks : [...stacks].reverse()) {
      for (const thing of stack) {
        const total = sum(beside[thing]!);
        if (total === 0) continue;
        const wanted = beside[thing]!.reduce((all, index) => all + middle(forth ? links[index]!.source : links[index]!.target) * links[index]!.amount, 0) / total;
        tops[thing] = wanted - sizes[thing]! / 2;
      }
      stack.sort((a, b) => middle(a) - middle(b) || a - b);
      settle(stack);
    }
  }

  const bands = links.map(({ amount }) => ({ from: 0, to: 0, width: Number.isFinite(scale) ? amount * scale : 0 }));
  for (let thing = 0; thing < count; thing++) {
    for (const [side, end, other] of [[outgoing, "from", "target"], [incoming, "to", "source"]] as const) {
      let y = tops[thing]!;
      for (const index of [...side[thing]!].sort((a, b) => middle(links[a]![other]) - middle(links[b]![other]) || a - b)) {
        bands[index]![end] = y;
        y += bands[index]!.width;
      }
    }
  }
  return { columns: stacks.length, places: columns.map((column, thing) => ({ column, y: tops[thing]!, height: sizes[thing]! })), bands };
}
