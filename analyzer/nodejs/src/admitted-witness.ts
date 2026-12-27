/**
 * WHICH ADMITTED VALUES A CONFLICT REFUSES. Where every value a contract admits
 * has to be taken (`CompatibilityOptions.everySourceValue`), a conflict refuses
 * only the values it describes: one leaving a member out, one carrying it. A
 * union refuses a value only where every alternative refuses that one value, so
 * the alternatives' conflicts are joined into one description and asked whether
 * any single value can meet it: an alternative refusing a member's absence and
 * another refusing its presence together take every value.
 *
 * Browser-safe. No Rust twin: the Rust analyzer judges no schema comparison.
 */

/** One fact about a value, at a place of the comparison (`/a/b`, `/a[]/b`). */
type Fact =
  | { readonly path: string; readonly held: "present" | "absent" }
  /** The value there takes one alternative of the union `union` names. */
  | { readonly path: string; readonly union: string; readonly branch: number };

/** The values a conflict refuses: those meeting a fact, every part, or one. */
export type Witness = Fact | { readonly every: readonly Witness[] } | { readonly some: readonly Witness[] };

export const carrying = (path: string): Witness => ({ path, held: "present" });
export const lacking = (path: string): Witness => ({ path, held: "absent" });

/** What one alternative pair of a union found: the source alternative it reads,
 *  and what each of its conflicts refuses. */
export interface RefusedAlternative {
  readonly source: number;
  readonly refuses: readonly Witness[];
}

/**
 * The values the union met at `path` refuses, every one of `alternatives`
 * failing: for some alternative of the source, one value each of the target's
 * refuses. Undefined where no single value is refused by all of them.
 */
export function refusedByUnion(alternatives: readonly RefusedAlternative[], path: string, union: string): Witness | undefined {
  const bySource = new Map<number, Witness[]>();
  for (const { source, refuses } of alternatives) {
    const parts = bySource.get(source) ?? [];
    bySource.set(source, parts);
    parts.push({ some: refuses.map((witness) => seenFrom(witness, path)) });
  }
  const some = [...bySource]
    .map(([branch, parts]): Witness => ({ every: bySource.size > 1 ? [{ path, union, branch }, ...parts] : parts }))
    .filter((witness) => holdsForOne([witness], []));
  return some.length > 0 ? { some } : undefined;
}

/** `witness` as a union met at `from` reads it. What lies in an element of a
 *  list below it is that element's: another alternative may be refused by
 *  another one, so all it asks of the value is the list. */
function seenFrom(witness: Witness, from: string): Witness {
  if ("every" in witness) return { every: witness.every.map((part) => seenFrom(part, from)) };
  if ("some" in witness) return { some: witness.some.map((part) => seenFrom(part, from)) };
  const element = witness.path.indexOf("[]", from.length);
  return element < 0 ? witness : carrying(witness.path.slice(0, element));
}

const isAbove = (outer: string, inner: string): boolean =>
  inner.startsWith(outer) && (inner[outer.length] === "/" || inner[outer.length] === "[");

/** Whether no one value meets both facts: a fact holds of a member there. */
function contradict(a: Fact, b: Fact): boolean {
  const without = (absent: Fact, other: Fact) =>
    "held" in absent && absent.held === "absent" &&
    (isAbove(absent.path, other.path) || (absent.path === other.path && !("held" in other && other.held === "absent")));
  if (without(a, b) || without(b, a)) return true;
  return "union" in a && "union" in b && a.path === b.path && a.union === b.union && a.branch !== b.branch;
}

/** Whether one value meets every goal beside `facts`: the goal with the fewest
 *  ways left is tried first. */
function holdsForOne(goals: readonly Witness[], facts: readonly Fact[]): boolean {
  const known = [...facts];
  const open: Witness[][] = [];
  const pending = [...goals];
  for (let goal = pending.pop(); goal; goal = pending.pop()) {
    if ("every" in goal) pending.push(...goal.every);
    else if ("some" in goal) open.push([...goal.some]);
    else {
      const fact = goal;
      if (known.some((each) => contradict(each, fact))) return false;
      known.push(fact);
    }
  }
  let next: { ways: Witness[]; at: number } | undefined;
  for (const [at, some] of open.entries()) {
    const ways = some.filter((way) => "every" in way || "some" in way || !known.some((fact) => contradict(fact, way)));
    if (ways.length === 0) return false;
    if (!next || ways.length < next.ways.length) next = { ways, at };
  }
  if (!next) return true;
  const rest = open.filter((_, at) => at !== next.at).map((some): Witness => ({ some }));
  return next.ways.some((way) => holdsForOne([way, ...rest], known));
}
