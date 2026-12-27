/**
 * THE COMPARISON JUDGE: one judgement per comparison of two schema positions,
 * memoised by the position pair and the classes the judgement read there.
 *
 * A position is a node of a document — a kind's contract, a named shape's
 * class, a document a check built — identified by the objects it is, so two
 * classes of one shape are two positions. A judgement reading through a
 * reference (`content`) records the document each reference it followed was
 * answered with, and a memo entry answers again only where each is answered
 * alike: what the judgement read is part of its key. A judgement stopping at a
 * boundary (`CompatLookup.defers`) reads nothing beyond its positions, and
 * hands back what lies past each boundary as a deferred pair — the sub-verdict
 * its caller joins (`kind-contract-findings.ts`).
 *
 * Other pair verdicts (`pair`) share the one memo under a kind of their own.
 *
 * Browser-safe.
 */
import {
  judgeSchemaCompatibility,
  type CompatibilityOptions,
  type CompatibilityRoles,
  type CompatJudgement,
  type CompatLookup,
  type CompatSide,
} from "./schema-compat.js";
import { resolveSchemaReference } from "./schema-reference.js";

/** A stable number per object, for a memo keyed on the positions compared. */
const objectIds = new WeakMap<object, number>();
let nextObjectId = 0;
function objectId(value: object): number {
  let id = objectIds.get(value);
  if (id === undefined) objectIds.set(value, (id = nextObjectId++));
  return id;
}

/** How a judgement reads the references it meets. */
export type ComparisonReading =
  /** Through `lookup`, which reads nothing that varies: a boundary defers
   *  every named shape. `kind` names the judgements in the memo. */
  | { readonly kind: string; readonly lookup: CompatLookup }
  /** Every reference read through, each answered by `resolve` and recorded —
   *  `answer` is what a memo entry checks it against again. */
  | {
      readonly kind: string;
      readonly resolve: (ref: string) => Record<string, any> | undefined;
      readonly answer: (ref: string) => unknown;
      /** A boundary: the named shape a reference node names where the
       *  judgement defers the pair rather than reading it (`CompatLookup`).
       *  What it defers is fixed by `kind`. */
      readonly defers?: (node: Record<string, any>) => { readonly target: string; readonly pointer: string } | undefined;
      /** A `#…` reference read in its side's own document, and a named shape's
       *  own references in that shape: the document a side moves to is part of
       *  where it is. */
      readonly inDocument?: true;
    };

interface ContentEntry {
  readonly reads: ReadonlyMap<string, unknown>;
  readonly judgement: CompatJudgement;
}

export class ComparisonJudge {
  private readonly memo = new Map<string, unknown>();

  /** `observe` hears each judgement made, by kind and key. */
  constructor(private readonly observe?: (kind: string, key: string) => void) {}

  /** `compute` over one pair of positions, once per `kind` and `key`. */
  pair<V>(kind: string, key: string, compute: () => V): V {
    const memo = JSON.stringify([kind, key]);
    if (this.memo.has(memo)) return this.memo.get(memo) as V;
    this.observe?.(kind, key);
    const value = compute();
    this.memo.set(memo, value);
    return value;
  }

  /**
   * `source` held to `target`, judged once per position pair and the classes
   * read there. Whole, a reading through every reference; at a boundary, the
   * deferred pairs are the sub-verdicts it needs.
   */
  schemas(
    source: CompatSide,
    target: CompatSide,
    reading: ComparisonReading,
    roles?: CompatibilityRoles,
    options: CompatibilityOptions & { readonly beneathTypeArgument?: boolean; readonly path?: string } = {},
  ): CompatJudgement {
    const key = [
      options.path ?? "",
      objectId(source.node),
      objectId(source.root),
      objectId(target.node),
      objectId(target.root),
      options.beneathTypeArgument ? 1 : 0,
      options.targetFillsDefaults ? 1 : 0,
      options.targetRefusesUndeclared ? 1 : 0,
      options.everySourceValue ? 1 : 0,
      ...(roles ? [roles.source, roles.target] : []),
    ].join(".");
    if ("lookup" in reading) {
      return this.pair(reading.kind, key, () => judgeSchemaCompatibility(source, target, reading.lookup, roles, options));
    }
    const memo = JSON.stringify([reading.kind, key, source.at, target.at]);
    const entries = (this.memo.get(memo) as ContentEntry[] | undefined) ?? [];
    // In read order, stopping at the first that differs: each reference asked
    // is one this judgement reads too.
    const known = entries.find((entry) => [...entry.reads].every(([ref, answered]) => reading.answer(ref) === answered));
    if (known) return known.judgement;
    this.observe?.(reading.kind, key);
    const reads = new Map<string, unknown>();
    const lookup: CompatLookup = {
      ...(reading.defers ? { defers: reading.defers, deferFailedUnions: true } : {}),
      follow: (side) => {
        const ref = side.node.$ref;
        if (typeof ref !== "string") return side;
        if (reading.inDocument) {
          const found = resolveSchemaReference(ref, side.root, (shape) => {
            if (!reads.has(shape)) reads.set(shape, reading.answer(shape));
            return reading.resolve(shape);
          });
          return found ? { ...side, node: found.node, root: found.document, at: ref.startsWith("#") ? ref : "#" } : side;
        }
        if (!reads.has(ref)) reads.set(ref, reading.answer(ref));
        const resolved = reading.resolve(ref);
        return resolved ? { ...side, node: resolved } : side;
      },
      guardKey: reading.inDocument
        ? (left, right) => `${objectId(left.root)}${left.node.$ref}|${objectId(right.root)}${right.node.$ref}`
        : (left, right) => `${left.node.$ref}|${right.node.$ref}`,
    };
    const judgement = judgeSchemaCompatibility(source, target, lookup, roles, options);
    this.memo.set(memo, [...entries, { reads, judgement }]);
    return judgement;
  }
}

const judges = new WeakMap<object, ComparisonJudge>();

/** The comparison judge of the analysis `owner` (its definition registry)
 *  judges in. */
export function comparisonJudgeFor(owner: object): ComparisonJudge {
  let judge = judges.get(owner);
  if (!judge) judges.set(owner, (judge = new ComparisonJudge()));
  return judge;
}
