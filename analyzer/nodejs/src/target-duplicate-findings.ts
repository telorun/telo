/**
 * `TARGET_DUPLICATE` over every configuration at once, read off the one boot
 * walk lifted over the union (`boot-targets.ts`): a reach holds where an
 * earlier unguarded reach of its instance holds, worded by the first such
 * present in walk order — and, in each branch no configuration takes holding a
 * root `targets:` item or all or part of a `Telo.Target` of the entry's
 * modules, as the walk at the branch's witness finds it.
 *
 * A finding is in the raw form a configuration's own takes; placement moves it
 * to where it is written.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { BootGraphs } from "./boot-targets.js";
import type { UnreachableBranch } from "./choice-reading.js";
import type { ConditionedDeclaration, ConditionedExpansion } from "./conditioned-expansion.js";
import { readDeadBranches, type PassTable } from "./union-passes.js";

export interface TargetDuplicateInputs {
  readonly union: ConditionedExpansion;
  /** The root Application's declaration in the union, and its boot graph. */
  readonly boot: { readonly application: ConditionedDeclaration; readonly graphs: BootGraphs } | undefined;
  /** Whether a declaration of the entry's modules is a `Telo.Target`. */
  readonly isEntryTarget: (manifest: ResourceManifest) => boolean;
  readonly deadBranches: readonly UnreachableBranch[];
}

export function targetDuplicatePass(inputs: TargetDuplicateInputs): PassTable {
  const { boot, union } = inputs;
  // The documents a branch holding part of the boot graph is written in.
  const holders = new Set<ResourceManifest>(
    union.declarations.filter((d) => inputs.isEntryTarget(d.manifest)).map((d) => d.holder),
  );
  const holdsBoot = (branch: UnreachableBranch): boolean =>
    holders.has(branch.site.holder) || (branch.site.holder === boot?.application.holder && branch.keys[0] === "targets");
  return {
    found: (boot?.graphs.live.duplicates ?? []).map((duplicate) => ({ held: duplicate.held, render: (read) => [duplicate.render(read)] })),
    dead: readDeadBranches("targetDuplicates", inputs.deadBranches, (branch) =>
      boot && holdsBoot(branch)
        ? boot.graphs
            .at(branch.world)
            .duplicates.filter((duplicate) => duplicate.held)
            .map((duplicate) => ({ branch, render: (read) => [duplicate.render(read)] }))
        : [],
    ),
  };
}
