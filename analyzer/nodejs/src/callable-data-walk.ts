/**
 * The walk behind `CALLABLE_REFERENCE_NOT_DATA`, computed in any connectives:
 * booleans over one set of declarations, or presence conditions over every
 * configuration at once (`LoopLogic`).
 *
 * A declaration's VERDICT is the first thing in it, in order, that is not data
 * — its own refusal, or one a reference it holds reaches — each held where it
 * is the first: every step of the declaration is taken against the condition
 * no earlier step covered. A reference reaching a declaration already on the
 * way is a cycle. One verdict is kept per declaration, except one holding a
 * cycle's refusal, which depends on the way it was reached.
 *
 * What a declaration holds, where, and what its references reach is its
 * reader's (`validate-callable-data.ts` over one set of declarations,
 * `callable-data-findings.ts` over every configuration).
 *
 * Browser-safe.
 */
import type { LoopLogic } from "./dependency-graph.js";

/** Why a configuration is not data, at a place `At` of the declaration it is
 *  about. */
export type DataReason<At> =
  | { readonly kind: "expression"; readonly at: At; readonly tag: string }
  | { readonly kind: "scope"; readonly at: At }
  | { readonly kind: "need" }
  | { readonly kind: "cycle" }
  | { readonly kind: "module" };

/** One reference a step follows, and where it holds: to a declaration whose
 *  verdict it continues with, or ending at a reason of its own. */
export type DataRead<N, T, Name> =
  | { readonly held: T; readonly name: Name; readonly node: N; readonly viaInput: boolean }
  | { readonly held: T; readonly name: Name; readonly ends: DataReason<never>; readonly viaInput: boolean };

/** One step of a declaration, in order: a refusal of its own where it holds,
 *  or a reference site — its references in order. */
export type DataStep<N, T, Name, At> =
  | { readonly own: DataReason<At>; readonly held: T }
  | { readonly site: At; readonly reads: Iterable<DataRead<N, T, Name>> };

/** What a reader answers about its declarations. */
export interface DataWalk<N, T, Name, At> {
  readonly logic: LoopLogic<T>;
  /** What tells a declaration on the way from another. */
  identity(node: N): unknown;
  /** What its verdict is kept under; undefined to keep none. */
  memoKey(node: N): unknown;
  /** Where the memo key carries what entered a library — the import a walk
   *  came in through — a verdict that read none of it is kept once more under
   *  `key`, for every walk: `trailReads` counts the reads that entry decides. */
  readonly sharing?: { key(node: N): unknown; trailReads(): number };
  /** Its steps in order, read only as far as the walk needs them. */
  steps(node: N): Iterable<DataStep<N, T, Name, At>>;
}

/** A refusal and where it holds. `chain` names the references followed, from
 *  the first; `at` is the place in the first declaration judged the walk left
 *  it at — undefined at its root. */
export interface DataFinding<T, Name, At> {
  readonly chain: readonly Name[];
  readonly reason: DataReason<At>;
  readonly at: At | undefined;
  /** Whether the way to it crossed a library's resource input. */
  readonly viaInput: boolean;
  readonly held: T;
}

/** A declaration's verdict: its refusals, each named by the references
 *  followed past the declaration itself. */
interface Verdict<T, Name, At> {
  readonly found: readonly DataFinding<T, Name, At>[];
  readonly cyclic: boolean;
  /** Whether it read what the import a walk entered a library through decides. */
  readonly trailed: boolean;
}

export class DataJudge<N, T, Name, At> {
  private readonly memo = new Map<unknown, Verdict<T, Name, At>>();
  private readonly shared = new Map<unknown, Verdict<T, Name, At>>();

  constructor(private readonly walk: DataWalk<N, T, Name, At>) {}

  /** What `reads`, followed in order from a declaration on `stack`, reach:
   *  each refusal where it is the first. */
  reads(reads: Iterable<DataRead<N, T, Name>>, stack: readonly unknown[]): DataFinding<T, Name, At>[] {
    return this.follow(reads, stack, this.walk.logic.TRUE).found;
  }

  /** `node`'s own verdict, read from no declaration: each refusal named by the
   *  references past it. */
  verdict(node: N): DataFinding<T, Name, At>[] {
    return [...this.verdictOf(node, []).found];
  }

  private verdictOf(node: N, stack: readonly unknown[]): Verdict<T, Name, At> {
    const key = this.walk.memoKey(node);
    if (key !== undefined) {
      const known = this.memo.get(key);
      if (known) return known;
    }
    const { logic, sharing } = this.walk;
    const sharedKey = sharing?.key(node);
    if (sharedKey !== undefined) {
      const known = this.shared.get(sharedKey);
      if (known) return known;
    }
    const before = sharing?.trailReads();
    const inner = [...stack, this.walk.identity(node)];
    const found: DataFinding<T, Name, At>[] = [];
    let cyclic = false;
    let trailed = false;
    let remaining = logic.TRUE;
    for (const step of this.walk.steps(node)) {
      if (logic.isFalse(remaining)) break;
      if ("own" in step) {
        const held = logic.and(step.held, remaining);
        if (!logic.isFalse(held)) found.push({ chain: [], reason: step.own, at: atOf(step.own), viaInput: false, held });
        remaining = logic.and(remaining, logic.not(step.held));
        continue;
      }
      const followed = this.follow(step.reads, inner, remaining);
      for (const each of followed.found) found.push({ ...each, at: step.site });
      cyclic ||= followed.cyclic;
      trailed ||= followed.trailed;
      remaining = followed.remaining;
    }
    trailed ||= sharing !== undefined && sharing.trailReads() !== before;
    const verdict = { found, cyclic, trailed };
    if (key !== undefined && !cyclic) this.memo.set(key, verdict);
    if (sharedKey !== undefined && !cyclic && !trailed) this.shared.set(sharedKey, verdict);
    return verdict;
  }

  private follow(
    reads: Iterable<DataRead<N, T, Name>>,
    stack: readonly unknown[],
    from: T,
  ): { found: DataFinding<T, Name, At>[]; cyclic: boolean; trailed: boolean; remaining: T } {
    const { logic } = this.walk;
    const found: DataFinding<T, Name, At>[] = [];
    let cyclic = false;
    let trailed = false;
    let remaining = from;
    for (const read of reads) {
      if (logic.isFalse(remaining)) break;
      const end = (reason: DataReason<At>) => {
        const held = logic.and(read.held, remaining);
        if (!logic.isFalse(held)) found.push({ chain: [read.name], reason, at: undefined, viaInput: read.viaInput, held });
        remaining = logic.and(remaining, logic.not(read.held));
      };
      if ("ends" in read) {
        end(read.ends);
        continue;
      }
      if (stack.includes(this.walk.identity(read.node))) {
        cyclic = true;
        end({ kind: "cycle" });
        continue;
      }
      const verdict = this.verdictOf(read.node, stack);
      cyclic ||= verdict.cyclic;
      trailed ||= verdict.trailed;
      let covered = logic.FALSE;
      for (const each of verdict.found) {
        covered = logic.or(covered, each.held);
        const held = logic.and(logic.and(read.held, each.held), remaining);
        if (logic.isFalse(held)) continue;
        found.push({ ...each, chain: [read.name, ...each.chain], viaInput: read.viaInput || each.viaInput, held });
      }
      remaining = logic.and(remaining, logic.not(logic.and(read.held, covered)));
    }
    return { found, cyclic, trailed, remaining };
  }
}

/** The place a declaration's own refusal stands at: the root for a need. */
function atOf<At>(reason: DataReason<At>): At | undefined {
  return reason.kind === "expression" || reason.kind === "scope" ? reason.at : undefined;
}
