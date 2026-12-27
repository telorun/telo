import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * This CLI's own package directory: the nearest one at or above this code holding a
 * `package.json`, whichever file of it is running — `dist/telo.cjs`, a module of
 * `dist/`, or a source under Bun. `undefined` where no package holds the code, as
 * in a single-file executable.
 */
export function ownPackageDirectory(): string | undefined {
  for (let dir = path.dirname(fileURLToPath(import.meta.url)); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}
