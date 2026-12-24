import {
  collectModuleFileClaims,
  isModuleKind,
  readModuleSources,
  selectorMatches,
  type LoadedGraph,
  type PlatformTarget,
} from "@telorun/analyzer";
import { createArchiveReader, describeStagingFailure, ensureStagedEntry, readOwnerManifest } from "@telorun/kernel";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

/** What staging the `sources:` of a graph's local modules did. */
export interface StagedSources {
  /** Files, directories and links now at their pin. */
  readonly staged: number;
  /** Entries with no pin, which nothing can verify, so none was staged. */
  readonly unpinned: readonly string[];
  /** One line per module whose block cannot be read or whose entry could not be staged. */
  readonly failures: readonly string[];
}

/**
 * Stage every file a local module's `sources:` block declares, which a run
 * otherwise fetches on first use. A published module carries no such block — its
 * staged files ride in its own layers — so only modules read from a directory
 * are visited. Files go before links, so a link finds its file already verified.
 * With a platform, a file only other platforms load is left out.
 */
export async function stageLocalSources(graph: LoadedGraph, platform?: PlatformTarget): Promise<StagedSources> {
  const archives = createArchiveReader();
  const unpinned: string[] = [];
  const failures: string[] = [];
  let staged = 0;
  for (const [, module] of graph.modules) {
    const source = module.owner.source;
    if (!source.startsWith("file://")) continue;
    const moduleDoc = module.owner.manifests.find((m) => m && isModuleKind(m.kind));
    const { sources, problems } = readModuleSources(moduleDoc);
    const dir = path.dirname(fileURLToPath(source));
    for (const problem of problems) {
      failures.push(`${dir}: ${problem.message} (at ${problem.path}; run \`telo check\` for every problem)`);
    }
    if (problems.length > 0) continue;
    const elsewhere = platform ? filesOfOtherPlatforms(module.owner.text, platform) : undefined;
    for (const declared of sources) {
      const ordered = [
        ...declared.entries.filter((entry) => entry.kind !== "link"),
        ...declared.entries.filter((entry) => entry.kind === "link"),
      ];
      for (const entry of ordered) {
        if (elsewhere?.has(entry.path)) continue;
        try {
          const state = await ensureStagedEntry(dir, declared, entry, { archives });
          if (state.state === "unpinned") unpinned.push(`${dir}: '${entry.path}' of source '${declared.name}'`);
          else staged += 1;
        } catch (err) {
          failures.push(`${dir}: '${entry.path}' of source '${declared.name}' ${describeStagingFailure(err, entry.kind === "directory" ? "directory" : "file")}`);
        }
      }
    }
  }
  return { staged, unpinned, failures };
}

/** The module files every declaration naming them restricts to some other platform. */
function filesOfOtherPlatforms(manifest: string, platform: PlatformTarget): Set<string> {
  const declared = [
    ...readOwnerManifest(manifest).native.entries,
    ...collectModuleFileClaims(manifest).flatMap((claim) => ("selector" in claim ? [claim] : [])),
  ];
  const loaded = new Set(declared.filter(({ selector }) => selectorMatches(selector, platform)).map(({ path: file }) => file));
  return new Set(declared.map(({ path: file }) => file).filter((file) => !loaded.has(file)));
}
