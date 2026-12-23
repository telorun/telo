import { nodeIdFor } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";

/** The node id a module-scope declaration runs under in the module instance
 *  `importPath` leads to. */
export function moduleScopeId({ kind, metadata: { name, module } }: ResourceManifest, importPath: readonly string[]): string {
  return nodeIdFor({
    kind,
    metadata: { name, ...(module === undefined ? {} : { module }), ...(importPath.length > 0 ? { importPath } : {}) },
  } as ResourceManifest);
}
