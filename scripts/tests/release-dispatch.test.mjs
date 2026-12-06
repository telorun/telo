// The admission of a release workflow run by hand, against a scratch repository.
// Run: node --test scripts/tests/*.test.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { admitDispatch } from "../release-dispatch.mjs";

const root = mkdtempSync(join(tmpdir(), "telo-release-dispatch-"));
const outside = mkdtempSync(join(tmpdir(), "telo-release-dispatch-none-"));
after(() => [root, outside].forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const git = (...args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trim();
const put = (path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const commit = (message) => {
  git("add", "-A");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};
const REF = "refs/heads/release/1.0";
const APP = "apps/shop/telo.yaml";
const app = (source) => `kind: Telo.Application\nmetadata:\n  name: Shop\nimports:\n  Lib: ${source}\n`;

git("init", "-q", "-b", "release/1.0");
put(APP, app("../../modules/lib"));
put("file.txt", "version");
const v100 = commit("chore(release): version");
git("tag", "v1.0.0");

// A publication commit off the branch: only an import line respelled, tagged annotated.
git("checkout", "-q", "--detach");
put(APP, app("oci://ghcr.io/acme/lib@1.0.0#sha256-abc"));
const publication = commit("chore(release): publish v1.0.2");
git("tag", "-a", "-m", "v1.0.2", "v1.0.2");

// The same subject over a change that is not an import line: no publication commit.
git("checkout", "-q", v100);
put("file.txt", "unreviewed");
commit("chore(release): publish v1.0.3");
git("tag", "-a", "-m", "v1.0.3", "v1.0.3");

git("checkout", "-q", "-b", "feature", v100);
put("file.txt", "something unreviewed");
commit("something unreviewed");
git("tag", "v1.0.1");
git("branch", "v1.0.0");
git("checkout", "-q", "release/1.0");

describe("release-dispatch", () => {
  it("admits a tag whose release commit the branch holds, naming the commit it points at", () => {
    assert.deepEqual(admitDispatch({ cwd: root, ref: REF, tag: "v1.0.0", version: "1.0.0" }), { commit: v100 });
  });

  it("admits an annotated tag on a publication commit whose parent the branch holds", () => {
    assert.deepEqual(admitDispatch({ cwd: root, ref: REF, tag: "v1.0.2", version: "1.0.2" }), { commit: publication });
  });

  it("refuses a publication subject over a change that is not an import line", () => {
    assert.match(admitDispatch({ cwd: root, ref: REF, tag: "v1.0.3" }).refusal, /is not on this branch/);
  });

  it("refuses a tag on a commit the branch does not hold", () => {
    assert.match(admitDispatch({ cwd: root, ref: REF, tag: "v1.0.1", version: "1.0.1" }).refusal, /is not on this branch/);
  });

  it("names the tag's commit when a branch carries the same name", () => {
    assert.deepEqual(admitDispatch({ cwd: root, ref: REF, tag: "v1.0.0" }), { commit: v100 });
  });

  it("refuses a name that is not a release tag", () => {
    assert.match(admitDispatch({ cwd: root, ref: REF, tag: "feature" }).refusal, /is not a release tag/);
    assert.match(admitDispatch({ cwd: root, ref: REF, tag: "v1.0.0~1" }).refusal, /is not a release tag/);
  });

  it("refuses a release tag that does not exist", () => {
    assert.equal(admitDispatch({ cwd: root, ref: REF, tag: "v9.9.9" }).refusal, "v9.9.9 is no tag of a commit.");
  });

  it("refuses a run not dispatched from a release branch", () => {
    for (const ref of ["refs/heads/main", "refs/tags/v1.0.0", "refs/heads/release/1.0/x", undefined]) {
      assert.match(admitDispatch({ cwd: root, ref, tag: "v1.0.0" }).refusal, /dispatch it from the release branch/);
    }
  });

  it("refuses a tag that is not the version's", () => {
    assert.match(admitDispatch({ cwd: root, ref: REF, tag: "v1.0.0", version: "1.0.1" }).refusal, /released as v1\.0\.1/);
  });

  it("throws when git itself fails rather than refusing", () => {
    assert.throws(() => admitDispatch({ cwd: outside, ref: REF, tag: "v1.0.0" }), /git rev-parse/);
  });
});
