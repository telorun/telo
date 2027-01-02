/**
 * ONE INSTANCE OF AN IMPORTED LIBRARY OVER THE ENTRY'S CONFIGURATIONS: its
 * documents with every option of each choice they write kept, each held where
 * the import's bindings decide it — the library's twin of the entry's union.
 *
 * A choice no configuration decides leaves a stand-in, which whoever reads
 * past it leaves to the run: the library's own check judges the choice. Read
 * for what its choices need instead, each of its options stands there.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { branchesOf, ownChoicesOf, ownChoiceSources, STAND_IN, type InstanceDecisions, type WrittenExpression } from "./choice-reading.js";
import { expandUnion, type ChoiceStep, type ConditionedDeclaration, type ConditionedExpansion } from "./conditioned-expansion.js";
import { ConditionedNameIndex } from "./conditioned-name-index.js";
import { FALSE, TRUE, type Condition, type ConditionSpace } from "./presence-condition.js";
import { conditionedNames, type InstanceNames } from "./written-references.js";

export interface LibraryInstanceUnion {
  readonly union: ConditionedExpansion;
  /** Its declarations, every choice inside one an option node. */
  readonly manifests: readonly ResourceManifest[];
  readonly names: InstanceNames;
  /** Where each of its own choices is not decided, and by what. */
  readonly undecided: InstanceDecisions["undecided"];
  /** What its own choices read. */
  readonly choiceReads: readonly WrittenExpression[];
  declarationOf(manifest: ResourceManifest): ConditionedDeclaration | undefined;
  /** What decides the choices of `path` that are this instance's. */
  decidedBy(path: readonly ChoiceStep[]): readonly WrittenExpression[];
}

/**
 * The instance of a library at `path`, over `space`. `decisionsIn` decides its
 * choices; without it nothing does, and each option holds everywhere, for a
 * reader asking what the choices read before any is decided. `undecided`: what
 * stands where nothing decides a choice.
 */
export function libraryInstanceUnion(
  documents: readonly ResourceManifest[],
  path: readonly string[],
  space: ConditionSpace,
  decisionsIn: ((documents: readonly ResourceManifest[]) => InstanceDecisions) | undefined,
  undecided: "standIn" | "everyOption" = "standIn",
): LibraryInstanceUnion {
  const manifests = documents.map((m) => ({ ...m, metadata: { ...m.metadata, importPath: [...path] } }) as unknown as ResourceManifest);
  const sites = ownChoicesOf(manifests);
  const decided = decisionsIn?.(manifests);
  const options = new Map(
    sites.map((site) => {
      const open = decided ? space.some((decided.undecided.get(site.sentinel) ?? []).map(({ condition }) => condition)) : TRUE;
      const taken = new Map<string | null, Condition>(decided?.branches.get(site.sentinel));
      if (open === FALSE) return [site.sentinel, taken] as const;
      const standing = decided && undecided === "standIn" ? [STAND_IN] : [...branchesOf(site).map(([branch]) => branch), null];
      for (const branch of standing) taken.set(branch, space.or(taken.get(branch) ?? FALSE, open));
      return [site.sentinel, taken] as const;
    }),
  );
  const union = expandUnion(manifests, space, options, undefined, true);
  const declared = new Map(union.declarations.map((d) => [d.manifest, d]));
  const choiceReads = ownChoiceSources(sites);
  return {
    union,
    manifests: union.declarations.map((d) => d.manifest),
    names: conditionedNames(new ConditionedNameIndex(union), (m) => declared.get(m)?.path),
    undecided: decided?.undecided ?? new Map(),
    choiceReads,
    declarationOf: (manifest) => declared.get(manifest),
    decidedBy: (steps) => ownChoiceSources(steps.flatMap((step) => sites.filter((site) => site.sentinel === step.sentinel))),
  };
}
