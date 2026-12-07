import { pathDirname, pathJoin, pathRelative } from "../loader/paths";
import type { WorkspaceAdapter } from "../model";
import { WORKSPACE_MARKER } from "./deploy-block";

export interface MarkerFile {
  /** Absolute. */
  path: string;
  /** Null while no marker exists; the first deploy creates it. */
  text: string | null;
}

/**
 * The marker a deploy of the application reads: the nearest `telo-workspace.yaml` from the application's
 * directory up to the opened folder, else the one a first deploy would create there.
 */
export async function findMarker(adapter: Pick<WorkspaceAdapter, "readFile" | "listDir">, rootDir: string, appDir: string): Promise<MarkerFile> {
  const root = rootDir.replace(/\/+$/, "") || "/";
  for (let dir = appDir; ; dir = pathDirname(dir)) {
    const path = pathJoin(dir, WORKSPACE_MARKER);
    // A marker that is there and cannot be read refuses the deploy rather than reading as none.
    const entries = await adapter.listDir(dir);
    if (entries.some((entry) => entry.name === WORKSPACE_MARKER && !entry.isDirectory)) {
      return { path, text: await adapter.readFile(path) };
    }
    if (dir === root || dir === "/" || dir === pathDirname(dir)) break;
  }
  return { path: pathJoin(root, WORKSPACE_MARKER), text: null };
}

/** An application's directory relative to its marker's, `/`-separated, `.` at the same level. */
export function applicationPathIn(marker: MarkerFile, appDir: string): string {
  return pathRelative(pathDirname(marker.path), appDir);
}
