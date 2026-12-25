/** Tarjan's algorithm: the component index of each node. A component is numbered
 *  after every other component its nodes lead to. Iterative, so a long chain cannot
 *  exhaust the call stack. */
export function stronglyConnected(adjacency: readonly number[][]): number[] {
  const index: number[] = adjacency.map(() => -1);
  const low: number[] = adjacency.map(() => 0);
  const onStack: boolean[] = adjacency.map(() => false);
  const component: number[] = adjacency.map(() => -1);
  const stack: number[] = [];
  let next = 0;
  let count = 0;
  for (let start = 0; start < adjacency.length; start++) {
    if (index[start] !== -1) continue;
    // Each frame is a node and how many of its targets were read.
    const frames: [number, number][] = [[start, 0]];
    while (frames.length > 0) {
      const [node, read] = frames.pop()!;
      if (read === 0) {
        index[node] = low[node] = next++;
        stack.push(node);
        onStack[node] = true;
      } else {
        // Back from the target read last, whichever way it was read.
        const target = adjacency[node]![read - 1]!;
        if (onStack[target]) low[node] = Math.min(low[node]!, low[target]!);
      }
      const target = adjacency[node]![read];
      if (target !== undefined) {
        frames.push([node, read + 1]);
        if (index[target] === -1) frames.push([target, 0]);
        continue;
      }
      if (low[node] === index[node]) {
        let member: number;
        do {
          member = stack.pop()!;
          onStack[member] = false;
          component[member] = count;
        } while (member !== node);
        count++;
      }
    }
  }
  return component;
}
