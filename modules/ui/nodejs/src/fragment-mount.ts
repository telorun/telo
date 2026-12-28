/** The request header a page names its application's path prefix in when it reads a `fragment`; left out at the root. */
export const MOUNT_PATH_HEADER = "telo-mount-path";

/**
 * A request's path as the application that asked for it writes one: without
 * `mount`, the prefix the application is served under. A path not beginning
 * with it had it removed on the way and stands as it is.
 */
export function appRelativePath(path: string, mount: string | undefined): string {
  if (mount === undefined || !path.startsWith(mount)) return path;
  const rest = path.slice(mount.length);
  return rest === "" ? "/" : rest.startsWith("/") ? rest : path;
}
