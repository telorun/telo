import * as path from "path";
import { hostEnv } from "./host-env.js";

/** The per-user cache directory of the platform — `$XDG_CACHE_HOME/telo` (else
 *  `~/.cache/telo`) on Linux, `~/Library/Caches/telo` on macOS,
 *  `%LOCALAPPDATA%\telo` on Windows — or `null` when its anchor is unset, which a
 *  caller answers with no disk cache rather than a directory the user never chose. */
export function platformUserCacheRoot(
  env: NodeJS.ProcessEnv = hostEnv(),
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA?.trim();
    return local ? path.join(local, "telo") : null;
  }
  const home = env.HOME?.trim();
  if (platform === "darwin") return home ? path.join(home, "Library", "Caches", "telo") : null;
  const xdg = env.XDG_CACHE_HOME?.trim();
  if (xdg) return path.join(xdg, "telo");
  return home ? path.join(home, ".cache", "telo") : null;
}

/** The cache root every remote entry (`oci://`, `http(s)://`) shares:
 *  `<per-user cache>/remote`. */
export function remoteCacheRoot(
  env: NodeJS.ProcessEnv = hostEnv(),
  platform: NodeJS.Platform = process.platform,
): string | null {
  const root = platformUserCacheRoot(env, platform);
  return root ? path.join(root, "remote") : null;
}
