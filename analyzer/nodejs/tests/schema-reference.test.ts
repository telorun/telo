import { describe, expect, it } from "vitest";
import {
  LeadsBack,
  MetNodes,
  OpenNodes,
  ROOT_PATH,
  SharedPaths,
  walkDepthFirst,
  type MetVisit,
  type NodeVisit,
} from "../src/schema-reference.js";

// The parts every schema walk is built of are no surface of the package: a reader
// shows one of its answers, never what it skipped or how deep it stood.

interface Node {
  readonly name: string;
  readonly to: Node[];
}

/** The nodes of `edges`, each leading to those written after it. */
function graph(edges: Record<string, string>): Record<string, Node> {
  const nodes = Object.fromEntries(Object.keys(edges).map((name) => [name, { name, to: [] as Node[] }]));
  for (const [name, to] of Object.entries(edges)) nodes[name]!.to.push(...[...to].map((next) => nodes[next]!));
  return nodes;
}

/** The names visited from `start` at one place, and each node met again as `<node>^`. */
function visited(start: Node): string {
  let out = "";
  walkDepthFirst<{ node: Node }>(
    { node: start },
    ({ node }) => {
      out += node.name;
      return node.to.map((next) => ({ node: next }));
    },
    ({ node }) => (out += `${node.name}^`),
  );
  return out;
}

describe("a depth-first walk", () => {
  it("visits a node several ways lead to once, at one place", () => {
    expect(visited(graph({ A: "BC", B: "D", C: "D", D: "E", E: "" }).A!)).toBe("ABDEC");
  });

  it("visits a node leading back to itself on every way to it, and closes on what is open", () => {
    // B and C lead to each other, so what one closes on depends on which was entered first.
    expect(visited(graph({ A: "BC", B: "C", C: "B" }).A!)).toBe("ABCB^CBC^");
    // S only leads to a cycle: the way it is reached by changes nothing.
    expect(visited(graph({ A: "SS", S: "B", B: "B" }).A!)).toBe("ASBB^");
  });

  it("visits the same nodes whether or not its reader asks what is met again", () => {
    const { r } = graph({ r: "xy", x: "yn", y: "x", n: "" });
    const names = (metOpen?: () => void): string => {
      let out = "";
      walkDepthFirst<NodeVisit>({ node: r! }, ({ node }) => ((out += (node as Node).name), (node as Node).to.map((to) => ({ node: to }))), metOpen);
      return out;
    };
    expect(names(() => {})).toBe("rxynyx");
    expect(names()).toBe("rxynyx");
  });

  it("tells one node at two places, and against two values, apart", () => {
    const list: Node = graph({ L: "" }).L!;
    const seen: unknown[] = [];
    walkDepthFirst<NodeVisit & { depth: number }>({ node: list, value: 0, place: 0, depth: 0 }, ({ node, depth }) => {
      seen.push(depth);
      const next = { node, value: depth + 1, place: depth + 1, depth: depth + 1 };
      return depth < 3 ? [next, next] : [];
    });
    expect(seen).toEqual([0, 1, 2, 3]);
  });

  it("asks for what a visit leads to only once what stands before it is left", () => {
    const { A } = graph({ A: "BC", B: "D", C: "", D: "" });
    const said: string[] = [];
    walkDepthFirst<{ node: Node }>({ node: A! }, function* ({ node }) {
      said.push(`+${node.name}`);
      for (const next of node.to) yield { node: next };
      said.push(`-${node.name}`);
    });
    expect(said.join("")).toBe("+A+B+D-D-B+C-C-A");
  });

  it("closes on a node a visit holds beside its own, until the visit is left", () => {
    const { A, B, C } = graph({ A: "", B: "", C: "" }) as Record<"A" | "B" | "C", Node>;
    const met: string[] = [];
    const held: boolean[] = [];
    // A holds B, then leads to C, which leads to B, which holds B and A.
    walkDepthFirst<{ node: Node }>(
      { node: A },
      ({ node }, reading) => {
        if (node === A) {
          held.push(reading.hold(B), reading.hold(B));
          return [{ node: C }, { node: C }];
        }
        held.push(reading.hold(A));
        return [{ node: B }];
      },
      ({ node }, open) => met.push(`${node.name} of ${open.node.name}`),
    );
    expect(held).toEqual([true, false, false, false]);
    expect(met).toEqual(["B of A", "B of A"]);
  });

  it("skips a visit whose own chain closes on a node it holds", () => {
    // Each level is followed through a reference closing on itself, and leads twice to the next.
    const levels = 40;
    const nodes = Array.from({ length: levels }, (_, i) => ({ name: `${i}`, to: [] as Node[] }));
    let visits = 0;
    walkDepthFirst<{ node: Node; at: number }>({ node: nodes[0]!, at: 0 }, ({ at }, reading) => {
      visits++;
      const looping = {};
      expect([reading.hold(looping), reading.hold(looping)]).toEqual([true, false]);
      const next = nodes[at + 1];
      return next && [{ node: next, at: at + 1 }, { node: next, at: at + 1 }];
    });
    expect(visits).toBe(levels);
  });

  it("ends where the reader says", () => {
    const { A } = graph({ A: "BC", B: "D", C: "", D: "E", E: "" });
    let out = "";
    walkDepthFirst<{ node: Node }>({ node: A! }, ({ node }, reading) => {
      out += node.name;
      if (node.name === "D") reading.end();
      return node.to.map((next) => ({ node: next }));
    });
    expect(out).toBe("ABD");
  });

  it("costs what it visits, along a chain and through diamonds", () => {
    for (const length of [10_000, 20_000]) {
      // Each node leads twice to the next.
      const nodes = Array.from({ length }, (_, i) => ({ name: `${i}`, to: [] as Node[] }));
      nodes.forEach((node, i) => i + 1 < length && node.to.push(nodes[i + 1]!, nodes[i + 1]!));
      let visits = 0;
      walkDepthFirst<{ node: Node }>({ node: nodes[0]! }, ({ node }) => {
        visits++;
        return node.to.map((next) => ({ node: next }));
      });
      expect(visits).toBe(length);
    }
  });
});

it("a key is open once, with what it was entered with, until it is left", () => {
  const open = new OpenNodes<string, number>();
  expect([open.enter("a", 1), open.enter("a", 2), open.enteredWith("a")]).toEqual([true, false, 1]);
  open.leave("a");
  expect([open.enteredWith("a"), open.enter("a", 3)]).toEqual([undefined, true]);
});

it("a path is one id however it is reached, written out where it is asked for", () => {
  const paths = new SharedPaths<string | number>();
  const items = paths.extend(paths.extend(ROOT_PATH, "a"), 0);
  expect(paths.extend(paths.extend(ROOT_PATH, "a"), 0)).toBe(items);
  expect(paths.extend(paths.extend(ROOT_PATH, "a"), "0")).not.toBe(items);
  expect([paths.segments(paths.extend(items, "b")), paths.segments(ROOT_PATH)]).toEqual([["a", 0, "b"], []]);
});

it("a node leads back to itself where a way from it does, answered once per node", () => {
  const nodes = graph({ A: "B", B: "CS", C: "B", S: "S", D: "" });
  const leadsBack = new LeadsBack<Node>();
  let read = 0;
  const asked = (name: string) =>
    leadsBack.answer(nodes[name]!, (at) => at, (at) => {
      read++;
      return at.to;
    });
  expect(["A", "B", "C", "S", "D"].map(asked)).toEqual([false, true, true, true, false]);
  expect(read).toBe(5);
});

describe("the nodes a walk has met", () => {
  /** What a walk meeting each node once until it leaves the one that led there twice over records:
   *  as a walk visiting every way, or skipping what {@link MetNodes} says repeats. */
  function recorded(start: Node, skip: boolean): { out: Set<string>; visits: number } {
    const met = new MetNodes<Node>();
    const visitsOf = new Map<Node, MetVisit<Node>>();
    const out = new Set<string>();
    let visits = 0;
    const walk = (node: Node): void => {
      if (met.stops(node)) {
        out.add(`${node.name}^`);
        return;
      }
      const before = visitsOf.get(node);
      if (skip && before && met.repeats(before)) return;
      visits++;
      met.begin();
      met.meet(node);
      out.add(node.name);
      for (const next of node.to) {
        const mark = met.mark();
        walk(next);
        met.forget(mark);
      }
      visitsOf.set(node, met.end());
    };
    walk(start);
    return { out, visits };
  }

  it("tell a visit that would find what an earlier one found", () => {
    const levels = 12;
    const nodes = Array.from({ length: levels }, (_, i) => ({ name: `${i}`, to: [] as Node[] }));
    nodes.forEach((node, i) => i + 1 < levels && node.to.push(nodes[i + 1]!, nodes[i + 1]!));
    expect(recorded(nodes[0]!, false).visits).toBe(2 ** levels - 1);
    expect(recorded(nodes[0]!, true).visits).toBe(levels);
  });

  it("have a walk visit again what would find something else", () => {
    // C is visited with B met, and again without: only then does it lead on, B closing on it. D repeats.
    const { A } = graph({ A: "BC", B: "CD", C: "B", D: "" });
    const every = recorded(A!, false);
    const skipping = recorded(A!, true);
    expect([...skipping.out]).toEqual([...every.out]);
    expect([every.visits, skipping.visits]).toEqual([7, 6]);
  });

  it("are, once a visit is skipped, those it left met", () => {
    const met = new MetNodes<string>();
    met.begin();
    met.meet("a");
    const visit = met.end();
    const mark = met.mark();
    met.forget({ met: 0, leaving: 0 });
    expect([mark.met, met.stops("a")]).toEqual([1, false]);
    expect([met.repeats(visit), met.stops("a")]).toEqual([true, true]);
  });
});
