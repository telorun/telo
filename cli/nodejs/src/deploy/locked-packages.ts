import {
  WORKSPACE_FILENAME,
  fetchSourceBytes,
  processSourceMirror,
  readTarGz,
  type PackageSupply,
} from "@telorun/kernel";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseYaml } from "yaml";

/**
 * The packages a committed lockfile fixes, fetched by their `resolved` URL and `integrity` when the
 * tree being built has none installed (deploy contract generation 2, `kernel/specs/deploy-contract.md`
 * §2.1). Fetching is the tarball held to its integrity and extracted: no lifecycle script runs, and
 * nothing a package holds is executed. A fetch goes through `TELO_SOURCE_MIRROR` when it is set and
 * to the URL only when it is not.
 */

/** The lockfiles this release reads, in the order one directory's are preferred. */
export const READABLE_LOCKFILES = ["npm-shrinkwrap.json", "package-lock.json", "pnpm-lock.yaml"] as const;
/** Lockfiles an installer writes that this release cannot read. */
export const UNREADABLE_LOCKFILES = ["yarn.lock", "bun.lock", "bun.lockb", "deno.lock"] as const;

const SUPPORTED = "package-lock.json or npm-shrinkwrap.json (lockfileVersion 2 or 3) and pnpm-lock.yaml (lockfileVersion 9)";
const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024;

/** One package as a lockfile fixes it. */
type Locked =
  | { readonly kind: "fetched"; readonly id: string; readonly name: string; readonly version: string; readonly url: string; readonly integrity: string }
  | { readonly kind: "local"; readonly id: string; readonly directory: string }
  | { readonly kind: "unfetchable"; readonly id: string; readonly reason: string };

interface Lockfile {
  readonly file: string;
  /** What `name` resolves to for a file in `directory`, an absolute directory of the tree. */
  fromTree(directory: string, name: string): Locked | undefined;
  /** What `name` resolves to for a file inside the locked package `owner`. */
  fromPackage(owner: Locked, name: string): Locked | undefined;
}

/** A failure to supply a package, worded for the diagnostic at the module's manifest. */
export class LockedPackageError extends Error {}

export class LockedPackages implements PackageSupply {
  private readonly lockfiles = new Map<string, Lockfile>();
  private readonly placed = new Map<string, Promise<string>>();
  /** Store directory name → the package laid out there and the lockfile fixing it. */
  private readonly owners = new Map<string, { lockfile: Lockfile; locked: Locked }>();
  private next = 0;

  constructor(
    /** An empty directory packages are laid out in, `<store>/<n>/node_modules/<name>`. */
    readonly store: string,
    /** The tree's root: a lockfile is looked for at or below it, never above. */
    private readonly root: string,
    private readonly fetchBytes: (url: string) => Promise<Buffer> = (url) => fetchSourceBytes(url),
  ) {}

  /** Every lockfile read so far, absolute. */
  get read(): string[] {
    return [...this.lockfiles.keys()].sort();
  }

  async locate(name: string, importer: string): Promise<string> {
    const owner = this.ownerOf(importer);
    const lockfile = owner?.lockfile ?? this.lockfileFor(path.dirname(importer), name, importer);
    const locked = owner ? lockfile.fromPackage(owner.locked, name) : lockfile.fromTree(path.dirname(importer), name);
    if (locked === undefined) {
      throw new LockedPackageError(
        `'${name}', imported by ${importer}, is not installed and ${lockfile.file} fixes no '${name}' for it. ` +
          `Install it, so the lockfile records it, and commit the lockfile.`,
      );
    }
    if (locked.kind === "unfetchable") {
      throw new LockedPackageError(
        `'${name}', imported by ${importer}, is not installed, and ${lockfile.file} fixes it ${locked.reason}, ` +
          `which only an installed node_modules supplies.`,
      );
    }
    const key = `${lockfile.file}\0${locked.id}`;
    let placed = this.placed.get(key);
    if (!placed) {
      placed = this.place(lockfile, locked, name);
      this.placed.set(key, placed);
    }
    return placed;
  }

  private ownerOf(importer: string): { lockfile: Lockfile; locked: Locked } | undefined {
    const relative = path.relative(this.store, importer);
    if (relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
    return this.owners.get(relative.split(path.sep)[0]!);
  }

  /** The nearest lockfile at or above `directory`, up to the workspace's marker and never above the root. */
  private lockfileFor(directory: string, name: string, importer: string): Lockfile {
    for (let dir = directory; ; dir = path.dirname(dir)) {
      const readable = READABLE_LOCKFILES.map((file) => path.join(dir, file)).filter(isFile);
      const chosen = readable[0]?.endsWith("npm-shrinkwrap.json") ? [readable[0]] : readable;
      if (chosen.length > 1) {
        throw new LockedPackageError(
          `'${name}', imported by ${importer}, is not installed, and ${chosen.join(" and ")} both fix its directory. ` +
            `Keep the lockfile of the installer the project uses.`,
        );
      }
      if (chosen.length === 1) return this.readLockfile(chosen[0]!);
      const unreadable = UNREADABLE_LOCKFILES.map((file) => path.join(dir, file)).find(isFile);
      if (unreadable !== undefined) {
        throw new LockedPackageError(
          `'${name}', imported by ${importer}, is not installed, and ${unreadable} is a lockfile this telo cannot ` +
            `read to fetch it. It reads ${SUPPORTED}.`,
        );
      }
      if (dir === this.root || isFile(path.join(dir, WORKSPACE_FILENAME)) || path.dirname(dir) === dir) break;
    }
    throw new LockedPackageError(
      `'${name}', imported by ${importer}, is not installed and no committed lockfile fixes it. Commit the ` +
        `lockfile your install wrote: ${SUPPORTED}.`,
    );
  }

  private readLockfile(file: string): Lockfile {
    const held = this.lockfiles.get(file);
    if (held) return held;
    const text = fs.readFileSync(file, "utf8");
    const lockfile = path.basename(file) === "pnpm-lock.yaml" ? pnpmLockfile(file, text) : npmLockfile(file, text);
    this.lockfiles.set(file, lockfile);
    return lockfile;
  }

  private async place(lockfile: Lockfile, locked: Extract<Locked, { kind: "fetched" | "local" }>, name: string): Promise<string> {
    const slot = String(this.next++);
    const root = path.join(this.store, slot);
    const target = path.join(root, "node_modules", ...name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    this.owners.set(slot, { lockfile, locked });
    if (locked.kind === "local") {
      fs.symlinkSync(locked.directory, target, process.platform === "win32" ? "junction" : "dir");
      return root;
    }
    const bytes = await this.fetchBytes(locked.url);
    if (!integrityHolds(locked.integrity, bytes)) {
      const mirror = processSourceMirror();
      throw new LockedPackageError(
        `${locked.name}@${locked.version} fetched from ${locked.url}${mirror ? ` (served by the source mirror ${mirror.base})` : ""} ` +
          `does not match the integrity ${lockfile.file} records for it.`,
      );
    }
    let entries;
    try {
      entries = await readTarGz(bytes, { maxBytes: MAX_EXTRACTED_BYTES });
    } catch (err) {
      throw new LockedPackageError(
        `${locked.name}@${locked.version} from ${locked.url} is not a package tarball: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    fs.mkdirSync(target);
    for (const entry of entries) {
      // npm installs no link a package tarball holds.
      if ("link" in entry) continue;
      // The first segment is the tarball's own directory (`package/`), which npm strips.
      const inside = entry.name.replace(/^(\.\/)+/, "").split("/").slice(1);
      if (inside.length === 0 || inside.at(-1) === "") continue;
      if (inside.some((segment) => segment === "" || segment === "." || segment === "..")) {
        throw new LockedPackageError(`${locked.name}@${locked.version} from ${locked.url} holds the path '${entry.name}', which leaves the package.`);
      }
      const file = path.join(target, ...inside);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, entry.content, { flag: "wx", mode: entry.executable ? 0o755 : 0o644 });
    }
    return root;
  }
}

function isFile(file: string): boolean {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
}

const ALGORITHMS = ["sha512", "sha384", "sha256", "sha1"] as const;

/** Subresource Integrity: the strongest algorithm the text lists decides, and any of its digests may match. */
function integrityHolds(integrity: string, bytes: Uint8Array): boolean {
  const listed = integrity
    .trim()
    .split(/\s+/)
    .map((token) => /^([a-z0-9]+)-([A-Za-z0-9+/=]+)(\?.*)?$/.exec(token))
    .filter((match): match is RegExpExecArray => match !== null);
  for (const algorithm of ALGORITHMS) {
    const digests = listed.filter((match) => match[1] === algorithm).map((match) => match[2]);
    if (digests.length === 0) continue;
    const actual = createHash(algorithm).update(bytes).digest("base64");
    return digests.includes(actual);
  }
  return false;
}

function unreadable(file: string, why: string): LockedPackageError {
  return new LockedPackageError(`${file} cannot be read to fetch what it fixes: ${why}. This telo reads ${SUPPORTED}.`);
}

/** The directory a file of the tree lies in, relative to the lockfile's, `/`-separated; undefined outside it. */
function treeRelative(file: string, directory: string): string | undefined {
  const relative = path.relative(path.dirname(file), directory);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  return relative.split(path.sep).join("/");
}

/** `a/b/c`, `a/b`, `a`, `` — Node's walk up a tree. */
function ancestors(relative: string): string[] {
  const found: string[] = [];
  for (let at = relative; ; at = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "") {
    found.push(at);
    if (at === "") return found;
  }
}

interface NpmEntry {
  name?: unknown;
  version?: unknown;
  resolved?: unknown;
  integrity?: unknown;
  link?: unknown;
  inBundle?: unknown;
}

/** `package-lock.json` / `npm-shrinkwrap.json`, lockfileVersion 2 or 3: `packages` keyed by install path. */
function npmLockfile(file: string, text: string): Lockfile {
  let document: { lockfileVersion?: unknown; packages?: unknown };
  try {
    document = JSON.parse(text) as typeof document;
  } catch {
    throw unreadable(file, "it is not JSON");
  }
  if (document.lockfileVersion !== 2 && document.lockfileVersion !== 3) {
    throw unreadable(file, `its lockfileVersion is ${JSON.stringify(document.lockfileVersion)}`);
  }
  if (typeof document.packages !== "object" || document.packages === null) throw unreadable(file, "it has no packages");
  const packages = document.packages as Record<string, NpmEntry>;
  const lockedAt = (key: string): Locked => {
    const entry = packages[key]!;
    if (entry.link === true) {
      if (typeof entry.resolved !== "string") return { kind: "unfetchable", id: key, reason: "as a link to no directory" };
      return { kind: "local", id: key, directory: path.resolve(path.dirname(file), entry.resolved) };
    }
    const name = typeof entry.name === "string" ? entry.name : key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    if (entry.inBundle === true) return { kind: "unfetchable", id: key, reason: "as bundled inside the package depending on it" };
    if (typeof entry.resolved !== "string" || !/^https?:\/\//.test(entry.resolved)) {
      return { kind: "unfetchable", id: key, reason: `by ${typeof entry.resolved === "string" ? `'${entry.resolved}'` : "no resolved URL"}` };
    }
    if (typeof entry.integrity !== "string") return { kind: "unfetchable", id: key, reason: "with no integrity" };
    return {
      kind: "fetched",
      id: key,
      name,
      version: typeof entry.version === "string" ? entry.version : "",
      url: entry.resolved,
      integrity: entry.integrity,
    };
  };
  const resolveFrom = (from: string, name: string): Locked | undefined => {
    for (const at of ancestors(from)) {
      const key = `${at === "" ? "" : `${at}/`}node_modules/${name}`;
      if (Object.prototype.hasOwnProperty.call(packages, key)) return lockedAt(key);
    }
    return undefined;
  };
  return {
    file,
    fromTree: (directory, name) => {
      const relative = treeRelative(file, directory);
      return relative === undefined ? undefined : resolveFrom(relative, name);
    },
    fromPackage: (owner, name) => resolveFrom(owner.id, name),
  };
}

interface PnpmDependencies {
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
}

/** `pnpm-lock.yaml`, lockfileVersion 9: importers by directory, packages and their snapshots by key. */
function pnpmLockfile(file: string, text: string): Lockfile {
  let document: { lockfileVersion?: unknown; importers?: unknown; packages?: unknown; snapshots?: unknown };
  try {
    document = (parseYaml(text) ?? {}) as typeof document;
  } catch {
    throw unreadable(file, "it is not YAML");
  }
  if (typeof document.lockfileVersion !== "string" || !/^9(\.|$)/.test(document.lockfileVersion)) {
    throw unreadable(file, `its lockfileVersion is ${JSON.stringify(document.lockfileVersion)}`);
  }
  const record = (value: unknown): Record<string, any> => (typeof value === "object" && value !== null ? (value as Record<string, any>) : {});
  const importers = record(document.importers) as Record<string, PnpmDependencies>;
  const packages = record(document.packages);
  const snapshots = record(document.snapshots) as Record<string, PnpmDependencies>;
  const dependencyOf = (holder: PnpmDependencies | undefined, name: string, dev: boolean): string | undefined => {
    const version = [holder?.dependencies, ...(dev ? [holder?.devDependencies] : []), holder?.optionalDependencies]
      .map((deps) => record(deps)[name])
      .find((value) => value !== undefined);
    const given = typeof version === "object" && version !== null ? (version as { version?: unknown }).version : version;
    return typeof given === "string" ? given : undefined;
  };
  const locked = (name: string, version: string, base: string): Locked => {
    if (version.startsWith("link:")) {
      return { kind: "local", id: `link:${base}/${version}`, directory: path.resolve(path.dirname(file), base, version.slice("link:".length)) };
    }
    const unpeered = version.split("(")[0]!;
    const snapshot = unpeered.lastIndexOf("@") > 0 ? version : `${name}@${version}`;
    const key = snapshot.split("(")[0]!;
    const at = key.lastIndexOf("@");
    const packageName = key.slice(0, at);
    const packageVersion = key.slice(at + 1);
    const resolution = record(record(packages[key]).resolution);
    if (Object.keys(resolution).length === 0) return { kind: "unfetchable", id: snapshot, reason: `with no resolution for '${key}'` };
    if (resolution.type !== undefined) return { kind: "unfetchable", id: snapshot, reason: `by a ${String(resolution.type)} resolution` };
    if (typeof resolution.integrity !== "string") return { kind: "unfetchable", id: snapshot, reason: "with no integrity" };
    const unscoped = packageName.slice(packageName.lastIndexOf("/") + 1);
    const url = typeof resolution.tarball === "string" ? resolution.tarball : `${DEFAULT_REGISTRY}/${packageName}/-/${unscoped}-${packageVersion}.tgz`;
    if (!/^https?:\/\//.test(url)) return { kind: "unfetchable", id: snapshot, reason: `by '${url}'` };
    return { kind: "fetched", id: snapshot, name: packageName, version: packageVersion, url, integrity: resolution.integrity };
  };
  return {
    file,
    fromTree: (directory, name) => {
      const relative = treeRelative(file, directory);
      if (relative === undefined) return undefined;
      for (const at of ancestors(relative)) {
        const key = at === "" ? "." : at;
        const version = dependencyOf(importers[key], name, true);
        if (version !== undefined) return locked(name, version, key);
      }
      return undefined;
    },
    fromPackage: (owner, name) => {
      if (owner.kind !== "fetched") return undefined;
      const version = dependencyOf(snapshots[owner.id], name, false);
      return version === undefined ? undefined : locked(name, version, ".");
    },
  };
}
