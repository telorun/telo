import { withoutCredentials } from "@telorun/deploy-protocol";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { GitError, git } from "./git.js";

/** Why a file read to make an archive is not fixed by the commit. */
export type SourceReason =
  | "modified"
  | "untracked"
  | "outside_repository"
  | "submodule_moved"
  | "lockfile_not_committed"
  | "lockfile_missing";

export interface SourceViolation {
  /** Relative to the application's work tree, `/`-separated; absolute for what lies outside it. */
  readonly path: string;
  readonly reason: SourceReason;
}

/** What the commit an application is at holds of the files it is built from. */
export interface SourceCommit {
  /** The full object id. Absent for a folder without git, and before the first commit. */
  readonly commit?: string;
  /** The remote's URL, with no credential. */
  readonly repository?: string;
  /** The application's directory in its work tree, `/`-separated, `.` at the root. */
  readonly path?: string;
  /** Files the repository's own `.gitignore` declares produced, which are admitted. */
  readonly gitIgnoredFiles: number;
  /** At most {@link MAX_VIOLATIONS}, by path. */
  readonly violations: readonly SourceViolation[];
  /** How many there are in all. */
  readonly total: number;
}

export const MAX_VIOLATIONS = 100;

const LOCKFILES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
] as const;

/** What a path is to the commit: as the commit has it, not, or unknown to git. */
type FileState = "clean" | "modified" | "absent";

/**
 * Judge every file an archive was made from against the commit of the application's work tree. Each
 * must be fixed by it: tracked and identical, an installed package a committed lockfile fixes, or a
 * file the repository's own `.gitignore` declares produced, which is admitted and counted. A folder
 * without git has nothing to be judged by. Throws {@link GitError} where there is git and it cannot
 * answer.
 */
export async function judgeSources(input: { sources: readonly string[]; application: string }): Promise<SourceCommit> {
  const application = realPath(input.application);
  const trees = new WorkTrees();
  const root = await trees.innermost(application);
  if (root === undefined) return { gitIgnoredFiles: 0, violations: [], total: 0 };
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), "telo-source-commit-"));
  try {
    return await new Judgement(trees, root, application, scratch).of(input.sources);
  } finally {
    await fsp.rm(scratch, { recursive: true, force: true });
  }
}

class Judgement {
  private readonly violations = new Map<string, SourceViolation>();
  /** Directories an installed package's lockfile is looked for from. */
  private readonly installedFrom = new Set<string>();
  private gitIgnoredFiles = 0;

  constructor(
    private readonly trees: WorkTrees,
    /** The application's work tree. */
    private readonly root: string,
    private readonly application: string,
    private readonly scratch: string,
  ) {}

  async of(sources: readonly string[]): Promise<SourceCommit> {
    const files = new Set(sources.flatMap(judgedPaths));
    const commit = await this.trees.head(this.root);
    if (commit === undefined) {
      for (const file of files) this.refuse(file, "untracked");
      return this.result({});
    }

    const byTree = new Map<string | undefined, string[]>();
    for (const file of files) {
      const tree = await this.trees.innermost(path.dirname(file), this.root);
      byTree.set(tree, [...(byTree.get(tree) ?? []), file]);
    }
    for (const [tree, held] of byTree) {
      if (tree !== undefined && (tree === this.root || (await this.isSubmodule(tree)))) await this.judgeHeld(tree, held);
      else await this.judgeOutside(tree, held);
    }
    for (const directory of this.installedFrom) await this.judgeLockfile(directory);

    const repository = await this.trees.remote(this.root);
    return this.result({
      commit,
      ...(repository === undefined ? {} : { repository: withoutCredentials(repository) }),
      path: posix(path.relative(this.root, this.application)) || ".",
    });
  }

  private result(said: Pick<SourceCommit, "commit" | "repository" | "path">): SourceCommit {
    const violations = [...this.violations.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { ...said, gitIgnoredFiles: this.gitIgnoredFiles, violations: violations.slice(0, MAX_VIOLATIONS), total: violations.length };
  }

  private refuse(file: string, reason: SourceReason): void {
    const named = this.within(file) ? posix(path.relative(this.root, file)) || "." : file;
    this.violations.set(`${reason} ${named}`, { path: named, reason });
  }

  private within(file: string): boolean {
    return file === this.root || file.startsWith(this.root + path.sep);
  }

  /** Whether `tree` is a submodule of the application's work tree, refusing each on the way that is
   *  not at the commit its parent's commit records. */
  private async isSubmodule(tree: string): Promise<boolean> {
    const moved: string[] = [];
    for (let at = tree; at !== this.root; ) {
      if (!this.within(at)) return false;
      const parent = await this.trees.innermost(path.dirname(at), this.root);
      if (parent === undefined || !this.within(parent)) return false;
      const recorded = await this.trees.recordedSubmodule(parent, at);
      if (recorded === undefined) return false;
      if (recorded === null || recorded !== (await this.trees.head(at))) moved.push(at);
      at = parent;
    }
    for (const submodule of moved) this.refuse(submodule, "submodule_moved");
    return true;
  }

  private async judgeHeld(tree: string, files: readonly string[]): Promise<void> {
    const states = await this.trees.states(tree, files, this.scratch);
    const unknown: string[] = [];
    for (const file of files) {
      const state = states.get(file)!;
      if (state === "modified") this.refuse(file, "modified");
      else if (state === "absent" && !this.isInstalled(file)) unknown.push(file);
    }
    const ignored = await this.ignoredByCommit(tree, unknown);
    for (const file of unknown) {
      if (ignored.has(file)) this.gitIgnoredFiles += 1;
      else this.refuse(file, "untracked");
    }
  }

  private async judgeOutside(tree: string | undefined, files: readonly string[]): Promise<void> {
    const packages = files.filter((file) => segments(file).includes("node_modules"));
    const tracked = tree === undefined || packages.length === 0 ? new Set<string>() : await this.trees.trackedIn(tree, packages);
    for (const file of files) {
      // A package stored outside the work tree is fixed by the application's own lockfile.
      if (tracked.has(file) || !segments(file).includes("node_modules")) this.refuse(file, "outside_repository");
      else if (!this.within(file) || !this.isInstalled(file)) this.installedFrom.add(this.application);
    }
  }

  /** Whether a file of the work tree lies in an installed package, whose lockfile is then held. */
  private isInstalled(file: string): boolean {
    const names = segments(path.relative(this.root, file));
    const at = names.indexOf("node_modules");
    if (at === -1) return false;
    this.installedFrom.add(path.join(this.root, ...names.slice(0, at)));
    return true;
  }

  /** The files the repository's own `.gitignore` files ignore, as the commit has those files. */
  private async ignoredByCommit(tree: string, files: readonly string[]): Promise<Set<string>> {
    const ignored = await this.trees.ignored(tree, files);
    const rules = new Set<string>();
    for (const file of ignored) {
      for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
        const rule = path.join(dir, ".gitignore");
        if (fs.existsSync(rule)) rules.add(rule);
        if (dir === tree) break;
      }
    }
    const states = await this.trees.states(tree, [...rules], this.scratch);
    const changed = new Set([...rules].filter((rule) => states.get(rule) !== "clean"));
    if (changed.size === 0) return ignored;
    const decidedBy = await this.trees.ignoreRules(tree, [...ignored]);
    return new Set([...ignored].filter((file) => decidedBy.has(file) && !changed.has(decidedBy.get(file)!)));
  }

  private async judgeLockfile(start: string): Promise<void> {
    for (let dir = start; ; dir = path.dirname(dir)) {
      const present = LOCKFILES.map((name) => path.join(dir, name)).filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
      if (present.length > 0) {
        const tree = (await this.trees.innermost(dir, this.root))!;
        const states = await this.trees.states(tree, present, this.scratch);
        const ignored = await this.trees.ignored(tree, present.filter((file) => states.get(file) === "absent"));
        const found = present.filter((file) => !ignored.has(file));
        if (found.length > 0) {
          const wrong = found.some((file) => states.get(file) !== "absent")
            ? found.filter((file) => states.get(file) === "modified")
            : found;
          for (const file of wrong) this.refuse(file, "lockfile_not_committed");
          return;
        }
      }
      if (dir === this.root) break;
    }
    this.refuse(start, "lockfile_missing");
  }
}

/** Git's answers, one question per work tree however many files it is about. */
class WorkTrees {
  private readonly roots = new Map<string, Promise<string | undefined>>();
  private readonly heads = new Map<string, Promise<string | undefined>>();
  private indexes = 0;

  /**
   * The innermost work tree holding `directory`. Below `within`, git not answering is an error;
   * elsewhere what holds a `.git` is a work tree of its own whatever git says of it.
   */
  innermost(directory: string, within?: string): Promise<string | undefined> {
    let found = this.roots.get(directory);
    if (!found) {
      found = this.find(directory, within);
      this.roots.set(directory, found);
    }
    return found;
  }

  private async find(directory: string, within: string | undefined): Promise<string | undefined> {
    if (fs.lstatSync(path.join(directory, ".git"), { throwIfNoEntry: false })) {
      try {
        // A `.git` that is no repository leaves git looking further up.
        if ((await git(directory, ["rev-parse", "--show-cdup"])).trim() === "") return directory;
      } catch (err) {
        if (within === undefined || directory === within || directory.startsWith(within + path.sep)) throw err;
        return directory;
      }
    }
    const parent = path.dirname(directory);
    return parent === directory ? undefined : this.innermost(parent, within);
  }

  /** The commit checked out; undefined before the first one. */
  head(tree: string): Promise<string | undefined> {
    let found = this.heads.get(tree);
    if (!found) {
      found = git(tree, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).then(
        (text) => text.trim(),
        (err: unknown) => {
          if (err instanceof GitError && err.status === 1) return undefined;
          throw err;
        },
      );
      this.heads.set(tree, found);
    }
    return found;
  }

  async remote(tree: string): Promise<string | undefined> {
    const read = (key: string): Promise<string | undefined> =>
      git(tree, ["config", "--get", key]).then(
        (text) => text.replace(/\n$/, "") || undefined,
        (err: unknown) => {
          if (err instanceof GitError && err.status === 1) return undefined;
          throw err;
        },
      );
    const origin = await read("remote.origin.url");
    if (origin !== undefined) return origin;
    const remotes = (await git(tree, ["remote"])).split("\n").filter(Boolean);
    return remotes.length === 1 ? read(`remote.${remotes[0]}.url`) : undefined;
  }

  /** The commit `parent`'s commit records for a submodule; null for one it does not record yet, undefined for none. */
  async recordedSubmodule(parent: string, submodule: string): Promise<string | null | undefined> {
    const name = posix(path.relative(parent, submodule));
    const inHead = (await this.head(parent)) === undefined ? undefined : (await this.headEntries(parent, [name])).get(name);
    if (inHead?.mode === "160000") return inHead.object;
    return (await this.indexModes(parent, [name])).get(name) === "160000" ? null : undefined;
  }

  /**
   * Each file's state against the commit, by git's own comparison, its line-ending and filter rules
   * and the executable bit included. It is made through an index of the commit's own entries, so no
   * flag of the repository's index hides a change.
   */
  async states(tree: string, files: readonly string[], scratch: string): Promise<Map<string, FileState>> {
    const named = new Map(files.map((file) => [gitPath(path.relative(tree, file)), file]));
    const names = [...named.keys()];
    const states = new Map<string, FileState>(files.map((file) => [file, "absent"]));
    const set = (name: string, state: FileState): void => {
      const file = named.get(name);
      if (file !== undefined) states.set(file, state);
    };
    const entries = (await this.head(tree)) === undefined ? new Map<string, HeadEntry>() : await this.headEntries(tree, names);
    const modes = await this.indexModes(tree, names);
    for (const name of modes.keys()) if (!entries.has(name)) set(name, "modified");
    const blobs = [...entries].filter(([, entry]) => entry.type === "blob");
    if (blobs.length === 0) return states;

    const env = { GIT_INDEX_FILE: path.join(scratch, `index-${this.indexes++}`) };
    await git(tree, ["update-index", "-z", "--index-info"], {
      env,
      input: blobs.map(([name, { mode, type, object }]) => `${mode} ${type} ${object}\t${name}\0`).join(""),
    });
    const changed = await git(
      tree,
      [
        ...["core.fsmonitor=", "core.untrackedCache=false", "core.splitIndex=false", "core.sparseCheckout=false", "diff.autoRefreshIndex=true"].flatMap((setting) => ["-c", setting]),
        // The archive carries the bit the filesystem has, whatever the repository says to ignore.
        ...(process.platform === "win32" ? [] : ["-c", "core.fileMode=true"]),
        "diff",
        "--name-only",
        "-z",
        "--no-relative",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--ignore-submodules=all",
      ],
      { env },
    );
    for (const [name, { mode }] of blobs) {
      // Where files have no bit, the archive carries the one the index records.
      const staged = process.platform === "win32" && (modes.get(name) ?? mode) !== mode;
      set(name, staged ? "modified" : "clean");
    }
    for (const name of records(changed)) set(name, "modified");
    return states;
  }

  /** The untracked files among `files` that the tree's `.gitignore` files ignore, and nothing else does. */
  async ignored(tree: string, files: readonly string[]): Promise<Set<string>> {
    const named = new Map(files.map((file) => [gitPath(path.relative(tree, file)), file]));
    const found = new Set<string>();
    for (const names of batches([...named.keys()])) {
      const listing = await git(tree, ["--literal-pathspecs", "ls-files", "-z", "--others", "--ignored", "--exclude-per-directory=.gitignore", "--", ...names]);
      for (const name of records(listing)) if (named.has(name)) found.add(named.get(name)!);
    }
    return found;
  }

  /** The `.gitignore` that decides each ignored file. */
  async ignoreRules(tree: string, files: readonly string[]): Promise<Map<string, string>> {
    const decidedBy = new Map<string, string>();
    let listing: string[];
    try {
      listing = records(
        await git(tree, ["-c", "core.excludesFile=", "check-ignore", "-z", "--verbose", "--stdin"], {
          input: files.map((file) => `${gitPath(path.relative(tree, file))}\0`).join(""),
        }),
      );
    } catch (err) {
      // Status 1 says that none is ignored.
      if (err instanceof GitError && err.status === 1) return decidedBy;
      throw err;
    }
    for (let at = 0; at + 3 < listing.length; at += 4) {
      const [source, , , name] = listing.slice(at, at + 4) as [string, string, string, string];
      if (path.posix.basename(source) === ".gitignore") decidedBy.set(path.join(tree, name), path.join(tree, source));
    }
    return decidedBy;
  }

  /** The files a work tree of somebody else's tracks; none where git does not answer for it. */
  async trackedIn(tree: string, files: readonly string[]): Promise<Set<string>> {
    const named = new Map(files.map((file) => [gitPath(path.relative(tree, file)), file]));
    try {
      const modes = await this.indexModes(tree, [...named.keys()]);
      return new Set([...modes.keys()].flatMap((name) => named.get(name) ?? []));
    } catch (err) {
      if (err instanceof GitError) return new Set();
      throw err;
    }
  }

  private async headEntries(tree: string, names: readonly string[]): Promise<Map<string, HeadEntry>> {
    const entries = new Map<string, HeadEntry>();
    for (const batch of batches(names)) {
      for (const line of records(await git(tree, ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", "HEAD", "--", ...batch]))) {
        const [, mode, type, object, name] = /^(\d{6}) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(line) ?? [];
        if (name !== undefined) entries.set(name, { mode: mode!, type: type!, object: object! });
      }
    }
    return entries;
  }

  private async indexModes(tree: string, names: readonly string[]): Promise<Map<string, string>> {
    const modes = new Map<string, string>();
    for (const batch of batches(names)) {
      for (const line of records(await git(tree, ["--literal-pathspecs", "ls-files", "-z", "--stage", "--", ...batch]))) {
        const [, mode, name] = /^(\d{6}) [0-9a-f]+ \d\t(.+)$/s.exec(line) ?? [];
        if (name !== undefined) modes.set(name, mode!);
      }
    }
    return modes;
  }
}

interface HeadEntry {
  readonly mode: string;
  readonly type: string;
  readonly object: string;
}

/**
 * The real paths a source stands for. A link is judged as itself and, unless it leads to a directory,
 * as what it leads to.
 */
function judgedPaths(source: string): string[] {
  const target = realPath(source);
  const stat = fs.lstatSync(source, { throwIfNoEntry: false });
  if (!stat?.isSymbolicLink()) return [target];
  const link = path.join(realPath(path.dirname(source)), path.basename(source));
  return fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() ? [link] : [link, target];
}

/** The path as the filesystem spells it; a file that is gone keeps its own spelling. */
function realPath(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    const parent = path.dirname(path.resolve(file));
    return parent === path.resolve(file) ? parent : path.join(realPath(parent), path.basename(file));
  }
}

function segments(file: string): string[] {
  return file.split(path.sep);
}

function posix(relative: string): string {
  return segments(relative).join("/");
}

/** A path as git names it, which composes what macOS may hold decomposed. */
function gitPath(relative: string): string {
  return process.platform === "darwin" ? posix(relative).normalize("NFC") : posix(relative);
}

function records(listing: string): string[] {
  return listing.split("\0").filter((record, at, all) => record !== "" || at < all.length - 1);
}

/** As many names per command as any platform's argument limit takes. */
const MAX_ARGUMENT_BYTES = process.platform === "win32" ? 16_000 : 96_000;

function* batches(names: readonly string[]): Generator<string[]> {
  let batch: string[] = [];
  let bytes = 0;
  for (const name of names) {
    const size = Buffer.byteLength(name) + 3;
    if (batch.length > 0 && bytes + size > MAX_ARGUMENT_BYTES) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(name);
    bytes += size;
  }
  if (batch.length > 0) yield batch;
}
