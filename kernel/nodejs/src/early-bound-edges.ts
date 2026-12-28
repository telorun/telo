/**
 * Which edges of a running application bind a holder to the declaration it was
 * built with, once another load replaces the one it runs: the analysis's
 * verdict over the two loads (`LoadReads`) and what the running resources read
 * themselves (`RuntimeReads`), with every edge neither accounts for.
 */
import { isDeepStrictEqual } from "node:util";
import type { EarlyBoundEdge, EarlyBinding, LoadReads } from "@telorun/analyzer";
import type { DeclarationKind, ReferenceContract } from "@telorun/sdk";
import type { ContractRead, DeclarationKindsRead, RuntimeReads } from "./runtime-reads.js";

/** One load as the edges of what runs are compared against it. */
export interface HeldLoad {
  readonly reads: LoadReads;
  /** Each declaration's signature, by node id. */
  readonly signatures: { get(id: string): string | undefined };
  /** This load's answer to a contract question another was asked; undefined
   *  where it has none. */
  contractOf(read: ContractRead): ReferenceContract | undefined;
  /** The kinds this load says a stored document may hold, where another was
   *  asked; undefined where it answers none. */
  declarationKindsOf(read: DeclarationKindsRead): readonly DeclarationKind[] | undefined;
  /** The declarations this load surely starts, given those that are started
   *  whatever it says. */
  surelyStarted(started: ReadonlySet<string>): ReadonlySet<string>;
}

/** What runs, by node id. */
export interface RunningGraph {
  readonly reads: RuntimeReads;
  /** What each resource was created holding. */
  readonly held: ReadonlyMap<string, ReadonlySet<string>>;
  /** What a holder read of a target it only dispatches, outside dispatch. */
  readonly undeclared: Iterable<{ readonly holder: string; readonly target: string; readonly members: readonly string[] }>;
}

/** Why an edge of a running application is early-bound. */
export type RunningBinding =
  | EarlyBinding
  /** The next load answers what the holder asked at `pointer` differently. */
  | { readonly by: "contract"; readonly pointer: string }
  /** The next load answers other kinds a stored document of `kind` may hold. */
  | { readonly by: "kinds"; readonly kind: string }
  /** The declaration the holder was handed reads differently in the next load. */
  | { readonly by: "declaration" }
  /** The holder keeps something derived from the target that nothing derives again. */
  | { readonly by: "kept" }
  /** The holder read `members` of a target its slot only dispatches. */
  | { readonly by: "undeclared"; readonly members: readonly string[] }
  /** The holder was created holding the target, and the analysis does not say why. */
  | { readonly by: "unrecorded" };

export interface RunningEdge extends Omit<EarlyBoundEdge, "because"> {
  readonly because: RunningBinding;
}

/** Whether the holder is out of date as it stands, whatever else is replaced. */
function outdates({ because: { by } }: RunningEdge): boolean {
  return by === "change" || by === "contract" || by === "kinds" || by === "declaration";
}

export class EarlyBoundEdges {
  constructor(readonly edges: readonly RunningEdge[]) {}

  /** The holders something of which the next load derives differently. */
  outdated(): Set<string> {
    return new Set(this.edges.filter(outdates).map(({ holder }) => holder));
  }
}

/** The early-bound edges of what `running` holds once `next` replaces
 *  `previous`, the load it was built from. */
export function earlyBoundEdges(previous: HeldLoad, next: HeldLoad, running: RunningGraph): EarlyBoundEdges {
  const declared = previous.reads.earlyBoundAgainst(next.reads);
  const edges: RunningEdge[] = [...declared];
  // A contract names its shapes, so its answer reads the same when one of them
  // changed; the analysis compares what they hold.
  const contractMoved = new Set(
    declared.flatMap(({ holder, target, because }) =>
      target === undefined && because.by === "change" && (because.fact === "inputType" || because.fact === "outputType") ? [holder] : [],
    ),
  );
  for (const [holder, targets] of running.held) {
    const covered = previous.reads.covers(holder);
    for (const target of targets) {
      if (target === holder || (covered && previous.reads.relates(holder, target))) continue;
      edges.push({ holder, target, because: { by: "unrecorded" } });
    }
  }
  for (const { holder, target, members } of running.undeclared) edges.push({ holder, target, because: { by: "undeclared", members } });
  for (const {
    holder: { id: holder },
    contracts,
    kinds,
    declarations,
    reached,
  } of running.reads.entries()) {
    for (const read of contracts) {
      if (!contractMoved.has(read.target) && isDeepStrictEqual(read.answer, next.contractOf(read))) continue;
      edges.push({ holder, target: read.target, because: { by: "contract", pointer: read.pointer } });
    }
    for (const read of kinds) {
      if (isDeepStrictEqual(read.answer, next.declarationKindsOf(read))) continue;
      edges.push({ holder, because: { by: "kinds", kind: read.kind } });
    }
    for (const target of declarations) {
      const signature = previous.signatures.get(target);
      if (signature !== undefined && signature === next.signatures.get(target)) continue;
      edges.push({ holder, target, because: { by: "declaration" } });
    }
    for (const target of reached) edges.push({ holder, target, because: { by: "kept" } });
  }
  return new EarlyBoundEdges(edges);
}
