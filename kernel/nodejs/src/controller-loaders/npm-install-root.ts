import type { PlatformTarget } from "@telorun/analyzer";
import { createHash } from "crypto";
import * as fs from "fs/promises";
import * as path from "path";
import { hostPlatformTarget } from "../bundle/module-artifact.js";
import { publishCacheFile } from "../cache-entries.js";

/**
 * Which runner directory a runner's npm install roots live in. Each install root
 * inside it is a content entry named by its dependency set (`npm-loader.ts`).
 *
 * A root holds two things that are a runner's own. Its realm packages re-export
 * what the running kernel exports (`npm-realm.ts`), and are named by that content.
 * Its controller may hold a native build, which neither another architecture or C
 * library nor another Node module version opens. The key is exactly those, so two
 * runners share a root precisely when each can load everything in it:
 *
 * - another telo version, or a build exporting another surface → another realm → apart;
 * - another architecture, C library or Node module version → apart;
 * - another installation of the same telo, the workspace mounted at another place
 *   or depth, or copied elsewhere (`WORKDIR /build` … `COPY --from=build /build /srv`)
 *   → one root, since every path recorded in it is relative and stays inside the cache.
 *
 * It never names the ENTRY MANIFEST: that would give every manifest of a workspace
 * a tree of its own, where the workspace-anchored cache exists for one.
 */
export function resolveInstallRoot(
  npmBase: string,
  realmName: string,
  target: PlatformTarget = hostPlatformTarget(),
): string {
  // A field the host cannot name is written empty, so fields never shift into one another.
  const fields = [realmName, target.os ?? "", target.arch ?? "", target.libc ?? "", target.abi ?? ""];
  return path.join(npmBase, createHash("sha256").update(fields.join("\0")).digest("hex").slice(0, 32));
}

/** Names what a runner directory was keyed from, for whoever is working out
 *  which runner wrote which roots. Read by nothing. */
export const INSTALL_ROOT_MARKER = ".telo-install-root.json";

/**
 * Write the marker once, when the runner directory is created. It is a pure
 * function of the directory's name, so it is published like any content entry
 * and never rewritten; the value it carries is the key's own inputs — never an
 * entry manifest, since one directory serves every manifest in the workspace
 * and naming one would name a coincidence.
 */
export async function writeInstallRootMarker(root: string, realmName: string): Promise<void> {
  const target = path.join(root, INSTALL_ROOT_MARKER);
  try {
    await fs.access(target);
    return;
  } catch {
    // Absent — this is the run that created the root.
  }
  const marker = { realm: realmName, ...hostPlatformTarget() };
  // A marker nothing reads must never fail an install.
  await fs
    .mkdir(root, { recursive: true })
    .then(() => publishCacheFile(target, JSON.stringify(marker, null, 2) + "\n"))
    .catch(() => {});
}
