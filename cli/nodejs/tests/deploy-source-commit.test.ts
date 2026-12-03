import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { GitError } from "../src/deploy/git.js";
import { MAX_VIOLATIONS, judgeSources } from "../src/deploy/source-commit.js";

/** What the commit says of the files an archive was made from. */

let dir: string;
let repo: string;
let home: NodeJS.ProcessEnv;

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "telo-source-commit-test-")));
  repo = path.join(dir, "repo");
  // A global configuration of the test's own, for git here and in the code under test.
  home = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = path.join(dir, "gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = T\n\temail = t@example.com\n[protocol \"file\"]\n\tallow = always\n[init]\n\tdefaultBranch = main\n");
});

afterEach(() => {
  for (const [name, value] of Object.entries(home)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function write(file: string, text = `${file}\n`): string {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

function commit(where = repo, message = "commit"): string {
  if (!fs.existsSync(path.join(where, ".git"))) git(where, "init");
  git(where, "add", "-A");
  git(where, "commit", "-m", message);
  return git(where, "rev-parse", "HEAD");
}

const judge = (...sources: string[]) => judgeSources({ sources, application: path.join(repo, "apps/shop") });
const reasons = async (...sources: string[]) => (await judge(...sources)).violations.map(({ path: file, reason }) => `${file}: ${reason}`);

describe("an application at a commit", () => {
  it("is at it with every file tracked and clean, whatever else is dirty", async () => {
    const files = [write("repo/apps/shop/telo.yaml"), write("repo/libs/ü name/src [1].ts")];
    write("repo/other/file.txt");
    const head = commit();
    git(repo, "remote", "add", "origin", "https://user:secret@git.example.com/acme/core.git");
    write("repo/other/file.txt", "dirty\n");
    write("repo/other/untracked.txt");
    expect(await judge(...files)).toEqual({
      commit: head,
      repository: "https://git.example.com/acme/core.git",
      path: "apps/shop",
      gitIgnoredFiles: 0,
      violations: [],
      total: 0,
    });
  });

  it("refuses a tracked file that differs from the commit, however git is told to look away", async () => {
    const [edited, added, hidden, skipped, mode, staged] = ["edited", "added", "hidden", "skipped", "mode", "staged"].map((name) => path.join(repo, "apps/shop", name));
    for (const file of [edited, hidden, skipped, mode, staged]) write(path.relative(dir, file!));
    commit();
    fs.writeFileSync(edited!, "changed\n");
    write("repo/apps/shop/added");
    git(repo, "add", "apps/shop/added");
    git(repo, "update-index", "--assume-unchanged", "apps/shop/hidden");
    fs.writeFileSync(hidden!, "changed\n");
    git(repo, "update-index", "--skip-worktree", "apps/shop/skipped");
    fs.writeFileSync(skipped!, "changed\n");
    git(repo, "config", "core.fileMode", "false");
    if (process.platform === "win32") git(repo, "update-index", "--chmod=+x", "apps/shop/mode");
    else fs.chmodSync(mode!, 0o755);
    fs.writeFileSync(staged!, "changed\n");
    git(repo, "add", "apps/shop/staged");
    const before = fs.readFileSync(path.join(repo, ".git/index"));
    expect(await reasons(edited!, added!, hidden!, skipped!, mode!, staged!)).toEqual(
      ["added", "edited", "hidden", "mode", "skipped", "staged"].map((name) => `apps/shop/${name}: modified`),
    );
    expect(fs.readFileSync(path.join(repo, ".git/index")).equals(before)).toBe(true);
  });

  it("compares as git does, so a checkout's line endings change nothing", async () => {
    const file = write("repo/apps/shop/text.txt", "one\ntwo\n");
    write("repo/.gitattributes", "*.txt text eol=crlf\n");
    commit();
    fs.writeFileSync(file, "one\r\ntwo\r\n");
    expect(await reasons(file)).toEqual([]);
  });

  it("admits and counts what its own .gitignore declares produced, and nothing a commit does not hold ignores", async () => {
    write("repo/apps/shop/telo.yaml");
    write("repo/.gitignore", "dist/\n");
    commit();
    fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL!, `${fs.readFileSync(process.env.GIT_CONFIG_GLOBAL!, "utf8")}[core]\n\texcludesFile = ${path.join(dir, "excludes").replaceAll("\\", "/")}\n`);
    write("excludes", "*.global\n");
    write("repo/.git/info/exclude", "*.private\n");
    const built = [write("repo/apps/shop/dist/a.js"), write("repo/apps/shop/dist/deep/b.js")];
    const others = [write("repo/apps/shop/a.global"), write("repo/apps/shop/a.private"), write("repo/apps/shop/new.txt")];
    expect(await judge(...built, ...others)).toMatchObject({
      gitIgnoredFiles: 2,
      violations: ["a.global", "a.private", "new.txt"].map((name) => ({ path: `apps/shop/${name}`, reason: "untracked" })),
    });

    // An uncommitted rule is not the commit's; the committed one still is.
    write("repo/apps/shop/.gitignore", "new.txt\n");
    expect(await judge(...built, others[2]!)).toMatchObject({ gitIgnoredFiles: 2, violations: [{ path: "apps/shop/new.txt", reason: "untracked" }] });
  });

  it("judges a link as itself and as what it leads to", async () => {
    write("repo/apps/shop/telo.yaml");
    const target = write("repo/apps/shop/target.txt");
    commit();
    const link = path.join(repo, "apps/shop/link.txt");
    fs.symlinkSync("target.txt", link);
    fs.writeFileSync(target, "changed\n");
    expect(await reasons(link)).toEqual(["apps/shop/link.txt: untracked", "apps/shop/target.txt: modified"]);
    fs.symlinkSync("../../apps", path.join(repo, "apps/shop/loop"));
    expect(await reasons(path.join(repo, "apps/shop/loop"))).toEqual(["apps/shop/loop: untracked"]);
  });

  it("refuses what lies outside its work tree", async () => {
    const manifest = write("repo/apps/shop/telo.yaml");
    commit();
    const sibling = write("sibling/index.ts");
    commit(path.join(dir, "sibling"));
    const nested = write("repo/vendor/nested.ts");
    commit(path.join(repo, "vendor"));
    const loose = write("loose.ts");
    expect(await reasons(manifest, sibling, loose, nested)).toEqual(
      [`${loose}: outside_repository`, `${sibling}: outside_repository`, "vendor/nested.ts: outside_repository"],
    );
  });

  it("refuses everything before the first commit", async () => {
    const manifest = write("repo/apps/shop/telo.yaml");
    git(repo, "init");
    expect(await judge(manifest)).toEqual({ gitIgnoredFiles: 0, violations: [{ path: "apps/shop/telo.yaml", reason: "untracked" }], total: 1 });
  });

  it("bounds what it lists and counts the rest", async () => {
    write("repo/apps/shop/telo.yaml");
    commit();
    const files = Array.from({ length: MAX_VIOLATIONS + 20 }, (_, at) => write(`repo/apps/shop/new-${at}.txt`));
    const judged = await judge(...files);
    expect([judged.violations.length, judged.total]).toEqual([MAX_VIOLATIONS, MAX_VIOLATIONS + 20]);
  });
});

describe("a submodule", () => {
  let file: string;

  beforeEach(() => {
    write("origin/inner/src/index.ts");
    commit(path.join(dir, "origin/inner"));
    write("origin/outer/src/index.ts");
    git(path.join(dir, "origin/outer"), "init");
    git(path.join(dir, "origin/outer"), "submodule", "add", path.join(dir, "origin/inner"), "inner");
    commit(path.join(dir, "origin/outer"));
    write("repo/apps/shop/telo.yaml");
    commit();
    git(repo, "submodule", "add", path.join(dir, "origin/outer"), "libs/outer");
    git(repo, "submodule", "update", "--init", "--recursive");
    file = path.join(repo, "libs/outer/inner/src/index.ts");
  });

  it("is held by the same rules at the commit its parent's records, however deep", async () => {
    commit();
    expect(await reasons(file)).toEqual([]);
    fs.writeFileSync(file, "changed\n");
    write("repo/libs/outer/new.ts");
    expect(await reasons(file, path.join(repo, "libs/outer/new.ts"))).toEqual(["libs/outer/inner/src/index.ts: modified", "libs/outer/new.ts: untracked"]);
  });

  it("is refused when it moved, or is not in the commit yet", async () => {
    expect(await reasons(file)).toEqual(["libs/outer: submodule_moved"]);
    commit();
    const inner = path.join(repo, "libs/outer/inner");
    write("repo/libs/outer/inner/src/other.ts");
    git(inner, "add", "-A");
    git(inner, "commit", "-m", "moved");
    expect(await reasons(file)).toEqual(["libs/outer/inner: submodule_moved"]);
  });
});

describe("an installed package", () => {
  const installed = () => write("repo/libs/greet/node_modules/leftpad/index.js");
  beforeEach(() => {
    write("repo/apps/shop/telo.yaml");
    write("repo/.gitignore", "node_modules/\n");
  });

  it("is fixed by the nearest committed lockfile at or above it, and is neither held nor counted itself", async () => {
    write("repo/pnpm-lock.yaml");
    commit();
    expect(await judge(installed())).toMatchObject({ gitIgnoredFiles: 0, violations: [] });
    fs.writeFileSync(path.join(repo, "pnpm-lock.yaml"), "changed\n");
    expect(await reasons(installed())).toEqual(["pnpm-lock.yaml: lockfile_not_committed"]);
    expect(await reasons(path.join(repo, "apps/shop/telo.yaml"))).toEqual([]);

    // A nearer lockfile decides, unless git ignores it.
    write("repo/libs/greet/package-lock.json");
    expect(await reasons(installed())).toEqual(["libs/greet/package-lock.json: lockfile_not_committed"]);
    write("repo/.gitignore", "node_modules/\npackage-lock.json\n");
    expect(await reasons(installed())).toEqual(["pnpm-lock.yaml: lockfile_not_committed"]);
    git(repo, "add", "-f", "libs/greet/package-lock.json");
    git(repo, "commit", "-m", "lock");
    write("repo/libs/greet/yarn.lock");
    expect(await reasons(installed())).toEqual([]);
  });

  it("is refused with no lockfile, named at the directory it is installed in", async () => {
    commit();
    expect(await reasons(installed())).toEqual(["libs/greet: lockfile_missing"]);
  });

  it("stored outside the work tree is fixed by the application's lockfile", async () => {
    write("repo/apps/shop/bun.lock");
    commit();
    const stored = write("node_modules/leftpad/index.js");
    expect(await reasons(stored)).toEqual([]);
    fs.rmSync(path.join(repo, "apps/shop/bun.lock"));
    expect(await reasons(stored)).toEqual(["apps/shop: lockfile_missing"]);
  });

  it("that is tracked is a file of the repository", async () => {
    const file = installed();
    git(repo, "init");
    git(repo, "add", "-f", "libs/greet/node_modules");
    commit();
    expect(await reasons(file)).toEqual([]);
    fs.writeFileSync(file, "changed\n");
    expect(await reasons(file)).toEqual(["libs/greet/node_modules/leftpad/index.js: modified"]);
  });
});

describe("without an answer from git", () => {
  it("a folder without git has nothing to be judged by", async () => {
    const manifest = write("repo/apps/shop/telo.yaml");
    expect(await judge(manifest)).toEqual({ gitIgnoredFiles: 0, violations: [], total: 0 });
  });

  it("a repository git cannot read is its own message", async () => {
    const manifest = write("repo/apps/shop/telo.yaml");
    commit();
    write("repo/.git/config", "[broken\n");
    const failed = await judge(manifest).catch((err: unknown) => err);
    expect(failed).toBeInstanceOf(GitError);
    expect((failed as GitError).message).toContain("config");
  });
});
