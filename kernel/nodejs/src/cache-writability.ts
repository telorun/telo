/**
 * The one writability rule of a cache root (`kernel/specs/runtime-seam.md` §9),
 * read by kernel loads and by the layer store: an existing root — else, for an
 * absent one, its nearest existing ancestor — failing a write check with
 * `EROFS` / `EACCES` is read-only. It is read and never written; any other
 * outcome counts as writable, so a write that then fails is reported by the
 * writer, not hidden here.
 */

import { accessSync, constants } from "node:fs";
import * as path from "node:path";
import type { Logger } from "@telorun/sdk";

/** Roots already announced as read-only, so each is said once per process. */
const announced = new Set<string>();

/** Whether `cacheRoot` can be added to. Says nothing. */
function canWriteCacheRoot(cacheRoot: string | null): boolean {
  if (!cacheRoot) return true;
  let probe = path.resolve(cacheRoot);
  for (;;) {
    try {
      accessSync(probe, constants.W_OK);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        const parent = path.dirname(probe);
        if (parent === probe) return true;
        probe = parent;
        continue;
      }
      return code !== "EROFS" && code !== "EACCES";
    }
  }
}

/**
 * `canWriteCacheRoot`, and for a read-only root an INFO through `log` the first
 * time this process judges it — never a process warning: a prepared tree mounted
 * read-only starts without one.
 */
export function judgeCacheRoot(cacheRoot: string | null, log: Logger | undefined): boolean {
  if (canWriteCacheRoot(cacheRoot)) return true;
  if (cacheRoot && !announced.has(cacheRoot)) {
    announced.add(cacheRoot);
    log?.info("The cache is read-only: what it holds is used and nothing is added", { "telo.cache.dir": cacheRoot });
  }
  return false;
}
