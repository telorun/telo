import {
  describeClaim,
  describeSelector,
  nativeClaimConflicts,
  nativeDirectoryHolding,
  nativeDirectoryOf,
  selectorKey,
  type ArtifactSelector,
  type ModuleFileClaim,
  type NativeDirectory,
  type NativeEntry,
} from "@telorun/analyzer";
import { selectByPatterns } from "@telorun/glob";
import type { PayloadLayer } from "@telorun/kernel";

/** Manifest-relative POSIX path of a selected file, grouped into the layer it
 *  belongs to. Content is read by the caller — this module decides membership
 *  only, so it stays testable without a filesystem. */
export interface LayerPlan {
  role: PayloadLayer["role"];
  selector?: ArtifactSelector;
  /** A native directory is one item here, whatever it holds. */
  files: string[];
  /** The native directories among `files`. */
  directories?: NativeDirectory[];
}

/** Where every selected file landed, for the publish-time printout. The author's
 *  only feedback that a file they meant as a controller sidecar ended up in the
 *  common layer, or that an asset they forgot to claim is not lazy. */
export interface Partition {
  layers: LayerPlan[];
  /** `assets:` patterns that matched nothing — almost always a typo, and invisible
   *  in `layers` because an empty layer is dropped. */
  unmatchedAssets: string[];
  /** `siblings=` patterns that matched nothing, with the claim that declared
   *  each one. */
  unmatchedSiblings: Array<{ origin: string; pattern: string }>;
}

/**
 * Partition the selected payload into the layers a module artifact ships.
 *
 * A **controller layer** per distinct selector, holding its entry points plus
 * whatever their sibling qualifiers claim. A **native layer** per distinct
 * selector of the module's `native:` entries, holding their files — a claim that
 * outranks `files:`, `assets:` and a sibling pattern selecting the same file, so
 * a platform's binary never ships to another platform. A native directory
 * outranks them for everything in it, and is one item of its layer. The **assets** layer
 * holds what `assets:` claims — it is fetched lazily, on first module-relative
 * access. The **common** layer holds everything left over.
 *
 * The sink runs toward correctness: an unclaimed file joins `common`, which is
 * materialized alongside *any* controller layer, so a sidecar nobody declared is
 * on disk before the controller that needs it imports. A forgotten declaration
 * therefore costs bytes, never a module-not-found at runtime. Both declarations
 * are optional and only ever buy laziness.
 *
 * `claims` is everything the manifest names — read by `collectModuleFileClaims`,
 * which asks each syntax's own owner (this module recognises neither a PURL nor
 * a YAML tag). `files` are the manifest-relative paths `selectFiles` produced;
 * `assetPatterns` is the author's `assets:` list. A claimed file joins the
 * payload whether or not `files:` selected it — the manifest already names it,
 * so restating it would be pure duplication. Layers with no files are dropped,
 * so a controller-only module publishes exactly one payload layer. `native` is
 * what `readNativeEntries` read off the module doc.
 *
 * A **browser layer** per distinct selector of the module's `exports.browser:`
 * entries, holding each entry and the files built beside it.
 *
 * A file built beside an entry point — a browser entry's chunks, the license
 * notices of a code entry point — ships wherever that entry does. It exists only
 * once the entry is built, so the caller that builds hands them in as
 * `builtBeside`, keyed by the entry's path.
 *
 * Throws when a `native:` entry names a file the manifest also names as code or
 * as an embed: a file extracts from exactly one layer.
 */
export function partitionLayers(
  claims: readonly ModuleFileClaim[],
  files: string[],
  assetPatterns: string[],
  native: readonly NativeEntry[] = [],
  builtBeside: ReadonlyMap<string, readonly string[]> = new Map(),
): Partition {
  const nativeFiles = new Set(native.map((entry) => entry.path));
  assertNativeFilesUnclaimed(native, claims);
  const directories = native.flatMap((entry) => nativeDirectoryOf(entry) ?? []);
  const inNativeDirectory = (file: string) => nativeDirectoryHolding(directories, file) !== undefined;

  // Narrowing predicates, so the controller branch reaches `selector` and
  // `siblings` as declared fields rather than through a non-null assertion —
  // the claim type is a discriminated union precisely so this is checked.
  const controllers = claims.filter(
    (claim): claim is Extract<ModuleFileClaim, { role: "controller" }> =>
      claim.role === "controller",
  );
  const libraries = claims.filter(
    (claim): claim is Extract<ModuleFileClaim, { role: "library" }> => claim.role === "library",
  );
  const browserEntries = claims.filter(
    (claim): claim is Extract<ModuleFileClaim, { role: "browser" }> => claim.role === "browser",
  );
  const claimedAssets = claims.filter((claim) => claim.role === "assets");
  /** Library entry points, by path: a file claimed as both a controller entry and
   *  a library entry belongs to the LIBRARY layer. That is the weaker
   *  precondition — a consumer resolving this module's specifier must reach the
   *  file without loading this module's controllers — and a module whose
   *  controllers are selected out of its one bundle is exactly that case. */
  const libraryFiles = new Set(
    libraries.flatMap((claim) => [claim.path, ...(builtBeside.get(claim.path) ?? [])]),
  );

  // A claimed file is part of the payload because the manifest names it, not
  // because `files:` restates it. `files:` keeps its role for everything the
  // manifest cannot otherwise see — static files, sidecars — and a module whose
  // only payload is its controller declares no `files:` at all.
  //
  // Sibling patterns are still matched against `files:` alone: a sibling is a
  // glob over the payload, so a pattern that selects nothing there means the
  // author forgot to include the file, which `unmatchedSiblings` reports.
  const selected = new Set([
    ...files,
    ...claims.map((claim) => claim.path),
    ...nativeFiles,
  ]);
  const unclaimed = new Set(
    [...files, ...claimedAssets.map((claim) => claim.path)].filter((file) => !inNativeDirectory(file)),
  );

  // Controller layers first: a file an entry point or sibling claims belongs to
  // that selector, never to assets or common, so the layer a kernel skips is
  // genuinely skippable. A file several candidates claim is copied into each of
  // their layers rather than taken by whichever came first — the alternative
  // leaves the later platform's layer missing a file it declared it needs, which
  // would break the "a declaration never costs correctness" guarantee.
  const bySelector = new Map<string, LayerPlan>();
  const unmatchedSiblings: Array<{ origin: string; pattern: string }> = [];

  // Library layers first, so a dual-claimed entry point is already spoken for
  // when the controller pass runs and is not copied into both.
  for (const claim of libraries) {
    const key = `library\0${selectorKey(claim.selector)}`;
    let plan = bySelector.get(key);
    if (!plan) {
      plan = { role: "library", selector: claim.selector, files: [] };
      bySelector.set(key, plan);
    }
    for (const file of [claim.path, ...(builtBeside.get(claim.path) ?? [])]) {
      unclaimed.delete(file);
      if (!plan.files.includes(file)) plan.files.push(file);
    }
  }

  for (const claim of controllers) {
    const key = `controller\0${selectorKey(claim.selector)}`;
    let plan = bySelector.get(key);
    if (!plan) {
      plan = { role: "controller", selector: claim.selector, files: [] };
      bySelector.set(key, plan);
    }
    const patterns = [...claim.siblings];
    const siblings = selectByPatterns([...selected], patterns, { applyDefaultIgnore: false });
    for (const pattern of patterns) {
      if (selectByPatterns([...selected], [pattern], { applyDefaultIgnore: false }).length === 0) {
        unmatchedSiblings.push({ origin: claim.origin, pattern });
      }
    }
    for (const file of [claim.path, ...(builtBeside.get(claim.path) ?? []), ...siblings]) {
      // A native file a sibling pattern also matches belongs to its platform's
      // native layer; copying it here would ship it to every host of this format.
      if (nativeFiles.has(file) || inNativeDirectory(file)) continue;
      unclaimed.delete(file);
      // A controller entry point that is also this module's library entry point
      // ships once, in the library layer; the controller layer would be a second
      // copy of the same bytes under a different digest.
      if (libraryFiles.has(file)) continue;
      if (!plan.files.includes(file)) plan.files.push(file);
    }
  }

  // An entry and everything built beside it ship together: a page that loads
  // the entry loads its chunks, and a chunk two entries share is in the layer
  // of each selector that needs it.
  for (const claim of browserEntries) {
    const key = `browser\0${selectorKey(claim.selector)}`;
    let plan = bySelector.get(key);
    if (!plan) {
      plan = { role: "browser", selector: claim.selector, files: [] };
      bySelector.set(key, plan);
    }
    for (const file of [claim.path, ...(builtBeside.get(claim.path) ?? [])]) {
      unclaimed.delete(file);
      if (!plan.files.includes(file)) plan.files.push(file);
    }
  }

  // Names sharing a selector share its layer; one path declared under several
  // names is one file.
  for (const entry of native) {
    const key = `native\0${selectorKey(entry.selector)}`;
    let plan = bySelector.get(key);
    if (!plan) {
      plan = { role: "native", selector: entry.selector, files: [] };
      bySelector.set(key, plan);
    }
    unclaimed.delete(entry.path);
    if (plan.files.includes(entry.path)) continue;
    plan.files.push(entry.path);
    const directory = nativeDirectoryOf(entry);
    if (directory) (plan.directories ??= []).push(directory);
  }

  // A file a tag embeds is an asset by declaration, so it needs no `assets:`
  // pattern to be lazy — the manifest already said what it is. A pattern can
  // still claim more, and a file claimed both ways is one file.
  const assetFiles = [
    ...new Set([
      ...claimedAssets.map((claim) => claim.path).filter((file) => unclaimed.has(file)),
      ...selectByPatterns([...unclaimed], assetPatterns, { applyDefaultIgnore: false }),
    ]),
  ].sort();
  for (const file of assetFiles) unclaimed.delete(file);
  const unmatchedAssets = assetPatterns.filter(
    (pattern) =>
      !pattern.startsWith("!") &&
      selectByPatterns([...selected], [pattern], { applyDefaultIgnore: false }).length === 0,
  );

  const layers: LayerPlan[] = [
    ...[...bySelector.values()].map((plan) => ({ ...plan, files: plan.files.sort() })),
    { role: "assets" as const, files: assetFiles },
    { role: "common" as const, files: [...unclaimed].sort() },
  ];

  return {
    layers: layers.filter((l) => l.files.length > 0),
    unmatchedAssets,
    unmatchedSiblings,
  };
}

/** Refuse a file both a `native:` entry and another manifest declaration name —
 *  the rule `telo check` reports as `NATIVE_PATH_CLAIMED`. */
function assertNativeFilesUnclaimed(
  native: readonly NativeEntry[],
  claims: readonly ModuleFileClaim[],
): void {
  const conflicts = nativeClaimConflicts(
    native,
    claims.map((claim) => ({ claim })),
  ).map(
    ({ entry, claim, inside }) =>
      `  '${inside ?? entry.path}': ${entry.origin} for ${describeSelector(entry.selector)}, and ` +
      describeClaim(claim),
  );
  if (conflicts.length === 0) return;
  throw new Error(
    `The manifest names ${conflicts.length === 1 ? "a file" : "files"} both as a native file ` +
      `and through another declaration:\n${conflicts.join("\n")}\n` +
      `A native file ships only in its platform's native layer, and a file extracts from ` +
      `exactly one layer. Give the native entry its own path, or drop the other declaration.`,
  );
}

/**
 * One line per layer for the publish output, so an author can see that a file they
 * meant as a sidecar or an asset landed in `common` instead.
 *
 * Patterns that matched nothing are reported too: an empty layer is dropped from
 * the partition, so a typo'd `assets:` glob would otherwise print nothing at all —
 * silence about the single mistake this output exists to catch.
 */
export function describePartition(partition: Partition): string[] {
  const lines = partition.layers.map((layer) => {
    const label = layer.selector ? `${layer.role} ${describeSelector(layer.selector)}` : layer.role;
    const directories = layer.directories?.length ?? 0;
    const files = layer.files.length - directories;
    return `${label}: ${[
      ...(files > 0 || directories === 0 ? [`${files} file(s)`] : []),
      ...(directories > 0 ? [`${directories} native ${directories === 1 ? "directory" : "directories"}`] : []),
    ].join(", ")}`;
  });
  for (const pattern of partition.unmatchedAssets) {
    lines.push(`assets pattern '${pattern}' matched no file`);
  }
  for (const { origin, pattern } of partition.unmatchedSiblings) {
    lines.push(`siblings pattern '${pattern}' matched no file (from ${origin})`);
  }
  return lines;
}
