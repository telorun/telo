import * as fs from "node:fs/promises";
import * as path from "node:path";
import { publishCacheDirectory } from "../cache-entries.js";
import { linkedEntryName, type GeneratedPackage } from "./linked-entries.js";

/**
 * The realm an npm install root takes: the generated packages a bundled
 * controller gets (`realm.ts`), published once under the npm base for every root
 * to depend on by `file:`. The package manager owns a root's tree and would prune
 * a package written into it, or shadow it with a registry copy; a dependency it
 * installed itself it keeps. Each package re-exports the running kernel's loaded
 * instance, so it holds where that kernel has no package directory to point at.
 */

/** Under the npm base, beside the runner directories. */
const REALM_DIRECTORY = "realm";

export interface NpmRealm {
  /** The entry's name: SHA-256 over each file's path and content in path order, first 32 hex. */
  readonly name: string;
  readonly packages: readonly GeneratedPackage[];
}

export function npmRealm(packages: readonly GeneratedPackage[]): NpmRealm {
  return { name: linkedEntryName([], filesOf(packages)), packages };
}

/** Publish `realm` under `npmBase`, unless it stands there already. */
export async function publishNpmRealm(npmBase: string, realm: NpmRealm): Promise<void> {
  const target = path.join(npmBase, REALM_DIRECTORY, realm.name);
  if (await exists(target)) return;
  await publishCacheDirectory(target, async (partial) => {
    for (const file of filesOf(realm.packages)) {
      const destination = path.join(partial, ...file.path.split("/"));
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, file.content);
    }
  });
}

/**
 * The `file:` dependency on each realm package of a root at `<npm base>/<runner>/<root>`.
 * Relative, as the package manager records it, so a root means the same thing
 * wherever the cache is mounted or copied.
 */
export function npmRealmDependencies(realm: NpmRealm): Record<string, string> {
  return Object.fromEntries(
    realm.packages.map(({ specifier }) => [specifier, `file:../../${REALM_DIRECTORY}/${realm.name}/${specifier}`]),
  );
}

function filesOf(packages: readonly GeneratedPackage[]): { path: string; content: string }[] {
  return packages.flatMap(({ specifier, files }) =>
    Object.entries(files).map(([name, content]) => ({ path: `${specifier}/${name}`, content })),
  );
}

async function exists(target: string): Promise<boolean> {
  return fs.access(target).then(
    () => true,
    () => false,
  );
}
