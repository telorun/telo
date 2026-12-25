import type { LoadedGraph, LoadedModule } from "./loaded-types.js";

/** Every module `graph`'s load read, the loaded ones first: what a reader keeping
 *  account of files asks (a cache, a watch list), never one asking what runs. */
export function modulesRead(graph: Pick<LoadedGraph, "modules" | "unloaded">): ReadonlyMap<string, LoadedModule> {
  if (!graph.unloaded || graph.unloaded.modules.size === 0) return graph.modules;
  return new Map([...graph.modules, ...graph.unloaded.modules]);
}
