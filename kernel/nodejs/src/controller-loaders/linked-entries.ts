import type { Logger } from "@telorun/sdk";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { publishCacheDirectory } from "../cache-entries.js";
import { shimPackageJson } from "./shim-package.js";
import { holdBuild, reclaimAfterPlacing } from "./superseded-builds.js";

/**
 * Linked entries (`kernel/specs/runtime-seam.md` §9). A bundle a published
 * content entry holds — a module's layer tree, a build of `controller-src/` — is
 * imported from `<cache root>/linked/<32 hex>/`: the bundle's entry with the
 * packages its bare imports resolve to (the realm names and one package per
 * sibling library) in `node_modules/` beside the bundle. The bundles a load
 * imports, with the sibling libraries each one's packages resolve to, form a
 * graph; each strongly connected set of it is one linked entry holding every
 * member's entry as `<32 hex>/<entry name>/`, so libraries that import each
 * other are each imported from one file and run as one module scope. A package
 * resolving to a member of its own set names it by a path relative to itself, one
 * resolving to another set by that set's absolute path, so sets are published in
 * dependency order. A bundle in a working copy is no member: its packages are
 * written beside it in place, by the caller. `linked/` is a build family with no
 * index entries.
 */

export const LINKED_DIRECTORY = "linked";

/** A generated package: its files, by name inside its `node_modules/` slot. */
export interface GeneratedPackage {
  readonly specifier: string;
  readonly files: Readonly<Record<string, string>>;
}

/** A bundle of a load's graph. */
export interface LinkedBundle {
  readonly file: string;
  /** The published content entry holding the bundle; absent for a working copy. */
  readonly entryRoot?: string;
  /** Each sibling library the bundle imports: its specifier, and the id of its bundle. */
  readonly libraries: readonly { readonly specifier: string; readonly target: string }[];
}

/** The package that makes `specifier` resolve to `target` — a file URL, or a path
 *  relative to the package's own directory. `export *` and nothing else: a
 *  library's entry exports named bindings, and a re-exported `default` that does
 *  not exist is a hard error at import. */
export function librarySpecifierPackage(specifier: string, target: string): GeneratedPackage {
  return {
    specifier,
    files: {
      "package.json": shimPackageJson(specifier, "sibling-library-shim", "./index.mjs"),
      "index.mjs": `export * from ${JSON.stringify(target)};\n`,
    },
  };
}

/** A file a linked entry generates: its `/`-separated path within the entry. */
export interface LinkedFile {
  readonly path: string;
  readonly content: string;
}

/**
 * The name of the linked entry whose members' entries are named `members` and
 * which generates `files`: the first 32 hex characters of SHA-256 over each
 * member's entry name in name order, each followed by a NUL, then each file's
 * path, a NUL, its bytes and a NUL, in path order.
 */
export function linkedEntryName(members: readonly string[], files: readonly LinkedFile[]): string {
  const hash = createHash("sha256");
  for (const name of [...members].sort(compare)) hash.update(name).update("\0");
  for (const file of [...files].sort((a, b) => compare(a.path, b.path))) {
    hash.update(file.path).update("\0").update(file.content).update("\0");
  }
  return hash.digest("hex").slice(0, 32);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Strongly connected sets of the graph reachable from `root`, each after every
 *  set it reaches (Tarjan's order). */
function connectedSets(graph: ReadonlyMap<string, LinkedBundle>, root: string): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const sets: string[][] = [];
  const visit = (id: string): void => {
    index.set(id, index.size);
    low.set(id, index.get(id)!);
    stack.push(id);
    onStack.add(id);
    for (const { target } of graph.get(id)!.libraries) {
      if (!index.has(target)) {
        visit(target);
        low.set(id, Math.min(low.get(id)!, low.get(target)!));
      } else if (onStack.has(target)) {
        low.set(id, Math.min(low.get(id)!, index.get(target)!));
      }
    }
    if (low.get(id) !== index.get(id)) return;
    const set: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      onStack.delete(member);
      set.push(member);
    } while (member !== id);
    sets.push(set);
  };
  visit(root);
  return sets;
}

const LINK_REFUSED = new Set(["EXDEV", "EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP", "EMLINK", "ENOSYS"]);

/** Places `source`'s files under `target` — hard-linked where the filesystem
 *  allows, else copied — leaving out every path in `slots`. */
async function placeTree(source: string, target: string, slots: ReadonlySet<string>, at = ""): Promise<void> {
  await fs.mkdir(path.join(target, at), { recursive: true });
  for (const entry of await fs.readdir(path.join(source, at), { withFileTypes: true })) {
    const rel = at === "" ? entry.name : path.posix.join(at, entry.name);
    if (slots.has(rel)) continue;
    const from = path.join(source, rel);
    const to = path.join(target, rel);
    if (entry.isSymbolicLink()) {
      const pointsAt = await fs.readlink(from);
      const resolved = await fs.stat(from).catch(() => undefined);
      await fs.symlink(pointsAt, to, resolved?.isDirectory() ? "dir" : "file");
    } else if (entry.isDirectory()) {
      await placeTree(source, target, slots, rel);
    } else {
      try {
        await fs.link(from, to);
      } catch (err) {
        if (!LINK_REFUSED.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
        await fs.copyFile(from, to);
      }
    }
  }
}

interface Member {
  readonly id: string;
  readonly bundle: LinkedBundle & { readonly entryRoot: string };
  /** The bundle's `/`-separated path within its entry. */
  readonly rel: string;
  readonly entryName: string;
  /** The member's directory within the set, `<32 hex>/<entry name>`. */
  readonly dir: string;
}

function memberOf(id: string, bundle: LinkedBundle & { readonly entryRoot: string }): Member {
  const rel = path.relative(bundle.entryRoot, bundle.file).split(path.sep).join("/");
  const entryName = path.basename(bundle.entryRoot);
  const hex = createHash("sha256").update(rel).digest("hex").slice(0, 32);
  return { id, bundle, rel, entryName, dir: `${hex}/${entryName}` };
}

/** Generated files of a member: its packages under `node_modules/` beside its bundle. */
function packagesOf(member: Member, packages: readonly GeneratedPackage[]): LinkedFile[] {
  const at = path.posix.join(member.dir, path.posix.dirname(member.rel), "node_modules");
  return packages.flatMap((pkg) =>
    Object.entries(pkg.files).map(([name, content]) => ({ path: path.posix.join(at, pkg.specifier, name), content })),
  );
}

export interface LinkOptions {
  /** `<cache root>/linked`; absent with no cache root, where a published bundle
   *  cannot be linked. */
  readonly linkedRoot: string | undefined;
  /** The realm's generated packages, beside every member. */
  readonly realm: readonly GeneratedPackage[];
  /** Runs `work` once per key for the load. */
  readonly once: <T>(key: string, work: () => Promise<T>) => Promise<T>;
  readonly log?: Logger;
}

/**
 * Publish the linked entries of every bundle reachable from `root`, holding each,
 * and answer the file each reachable bundle is imported from: a member's in its
 * linked entry, a working copy's where it lies.
 */
export async function linkGraph(
  graph: ReadonlyMap<string, LinkedBundle>,
  root: string,
  options: LinkOptions,
): Promise<Map<string, string>> {
  const imported = new Map<string, string>();
  for (const set of connectedSets(graph, root)) {
    const members: Member[] = [];
    for (const id of set) {
      const bundle = graph.get(id)!;
      if (bundle.entryRoot === undefined) imported.set(id, bundle.file);
      else members.push(memberOf(id, bundle as LinkedBundle & { entryRoot: string }));
    }
    if (members.length === 0) continue;
    const linkedRoot = options.linkedRoot;
    if (linkedRoot === undefined) {
      throw new Error(
        `the published bundle at "${members[0]!.bundle.file}" is imported from a linked entry, ` +
          `which needs a cache root, and this load has none`,
      );
    }
    const byId = new Map(members.map((member) => [member.id, member]));
    const dirs = new Set<string>();
    for (const member of members) {
      if (dirs.has(member.dir)) {
        throw new Error(`two bundles of one linked entry would share the directory '${member.dir}'`);
      }
      dirs.add(member.dir);
    }
    const placed = members.map((member) => ({
      member,
      packages: [
        ...options.realm,
        ...member.bundle.libraries.map(({ specifier, target }) => {
          const sibling = byId.get(target);
          if (!sibling) return librarySpecifierPackage(specifier, pathToFileURL(imported.get(target)!).href);
          const from = path.posix.join(member.dir, path.posix.dirname(member.rel), "node_modules", specifier);
          const relative = path.posix.relative(from, path.posix.join(sibling.dir, sibling.rel));
          return librarySpecifierPackage(specifier, relative.startsWith("../") ? relative : `./${relative}`);
        }),
      ],
    }));
    const files = placed.flatMap(({ member, packages }) => packagesOf(member, packages));
    const name = linkedEntryName(
      members.map((member) => member.entryName),
      files,
    );
    const target = path.join(linkedRoot, name);
    await options.once(`linked\0${target}`, () => publishLinkedEntry(target, linkedRoot, placed, files, options.log));
    for (const member of members) imported.set(member.id, path.join(target, ...member.dir.split("/"), ...member.rel.split("/")));
  }
  return imported;
}

async function publishLinkedEntry(
  target: string,
  linkedRoot: string,
  members: readonly { readonly member: Member; readonly packages: readonly GeneratedPackage[] }[],
  files: readonly LinkedFile[],
  log: Logger | undefined,
): Promise<void> {
  const publish = async () => {
    await fs.mkdir(linkedRoot, { recursive: true });
    const placed = await publishCacheDirectory(target, async (partial) => {
      for (const { member, packages } of members) {
        const beside = path.posix.join(path.posix.dirname(member.rel), "node_modules");
        const slots = new Set(packages.map((pkg) => path.posix.join(beside, pkg.specifier)));
        await placeTree(member.bundle.entryRoot, path.join(partial, ...member.dir.split("/")), slots);
      }
      for (const file of files) {
        const to = path.join(partial, ...file.path.split("/"));
        await fs.mkdir(path.dirname(to), { recursive: true });
        // A new file, never a write through a link placed above.
        await fs.writeFile(to, file.content, { flag: "wx" });
      }
    });
    if (placed) await reclaimAfterPlacing(linkedRoot, log);
  };
  const present = await fs.stat(target).then(
    () => true,
    () => false,
  );
  if (!present) await publish();
  // An old copy reclaimed between the look and the mark is published again.
  if (!(await holdBuild(target, log))) {
    await publish();
    await holdBuild(target, log);
  }
}
