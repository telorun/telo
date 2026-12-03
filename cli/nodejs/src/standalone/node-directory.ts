import * as path from "path";
import { fileURLToPath } from "url";
import { bakedVersion } from "../distribution-versions.js";

/** What `build-standalone.mjs --node-directory` bakes as `distribution`. */
export const NODE_DIRECTORY_DISTRIBUTION = "node-directory";

/**
 * The directory of a CLI the host's Node starts from the `-node` archive (`telo.mjs` beside
 * `telo.cjs`, esbuild's executable and `browser-entries/`), or undefined in any other
 * distribution. The bundle rewrites `import.meta.url` to its own file, so this is that file's
 * directory.
 */
export function nodeDirectory(): string | undefined {
  if (bakedVersion("distribution") !== NODE_DIRECTORY_DISTRIBUTION) return undefined;
  return path.dirname(fileURLToPath(import.meta.url));
}
