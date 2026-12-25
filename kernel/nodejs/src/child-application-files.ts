/**
 * The files a child application is made of, as they stood when it read them:
 * its modules, its controller sources and those of the applications it runs. A
 * child that is not running answers no reconcile, so whether it would run
 * differently now is asked of its files (`kernel/specs/runtime-seam.md` §4).
 */
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { modulesRead, type LoadedGraph, type LoadedModule, type Loader } from "@telorun/analyzer";
import { PackageURL } from "packageurl-js";
import { lastBuildInputs } from "./controller-loaders/source-bundle-builder.js";

export interface ApplicationFiles {
  /** The text of every module file, by its source. */
  readonly texts: ReadonlyMap<string, string>;
  /** The source each local controller is built from, where it is on disk — a
   *  published module names one it does not ship. */
  readonly controllers: ReadonlySet<string>;
  /** The host's time when they were read, which their modification times are on. */
  readonly readAt: number;
}

/** The files of the application at `source`, read through `loader` — whose memo
 *  the caller has cleared of what may have changed. One that cannot be loaded
 *  is told by why. */
export async function readApplicationFiles(source: string, loader: Loader): Promise<ApplicationFiles> {
  const texts = new Map<string, string>();
  const controllers = new Set<string>();
  const readAt = Date.now();
  const seen = new Set<string>();
  const visit = async (url: string): Promise<void> => {
    let graph: LoadedGraph;
    try {
      graph = await loader.loadGraph(await loader.resolveEntryPoint(url), { desugarImports: true, migrate: true });
    } catch (error) {
      texts.set(url, `unreadable: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (seen.has(graph.rootSource)) return;
    seen.add(graph.rootSource);
    for (const module of modulesRead(graph).values()) {
      for (const file of [module.owner, ...module.partials]) texts.set(file.source, file.text);
    }
    for (const module of graph.modules.values()) {
      for (const entry of controllerSourcesOf(module)) if (await isOnDisk(entry)) controllers.add(entry);
    }
    for (const { url: missing, error } of graph.errors) texts.set(missing, `unreadable: ${error.message}`);
    for (const loads of [...(graph.applicationSources?.values() ?? []), ...(graph.moduleApplicationSources?.values() ?? [])]) {
      for (const load of loads.values()) {
        if ("failure" in load) texts.set(load.failure.url, `unreadable: ${load.failure.error.message}`);
        else await visit(load.graph.rootSource);
      }
    }
  };
  await visit(source);
  return { texts, controllers, readAt };
}

/** Whether an application read as `before` would read something else as `now`. */
export async function applicationFilesChanged(
  before: ApplicationFiles,
  now: ApplicationFiles,
  cacheRoot: string | undefined,
): Promise<boolean> {
  if (before.texts.size !== now.texts.size) return true;
  for (const [source, text] of now.texts) if (before.texts.get(source) !== text) return true;
  for (const entry of before.controllers) {
    // What a build read is known only once it was built, so a source is held to
    // when the application was read rather than to how it stood then.
    const inputs = new Set([entry, ...(cacheRoot === undefined ? [] : await lastBuildInputs(entry, cacheRoot))]);
    for (const input of inputs) if (await modifiedSince(input, before.readAt)) return true;
  }
  return false;
}

async function isOnDisk(file: string): Promise<boolean> {
  return fs.access(file).then(
    () => true,
    () => false,
  );
}

async function modifiedSince(file: string, instant: number): Promise<boolean> {
  try {
    return (await fs.stat(file)).mtimeMs > instant;
  } catch {
    // Gone, or unreadable now: the next build reads something else.
    return true;
  }
}

/** The source each `local_path` controller of a module on disk is built from. */
function controllerSourcesOf(module: LoadedModule): string[] {
  if (!module.owner.source.startsWith("file:")) return [];
  const directory = path.dirname(fileURLToPath(module.owner.source));
  return [module.owner, ...module.partials]
    .flatMap((file) => file.manifests)
    .flatMap((manifest) => (manifest as { controllers?: unknown } | null)?.controllers ?? [])
    .flatMap((candidate) => {
      if (typeof candidate !== "string" || !candidate.startsWith("pkg:telo/")) return [];
      let parsed: PackageURL;
      try {
        parsed = PackageURL.fromString(candidate);
      } catch {
        // The load refuses a malformed controller where it is written.
        return [];
      }
      const local = parsed.qualifiers?.local_path;
      return local ? [path.resolve(directory, local)] : [];
    });
}
