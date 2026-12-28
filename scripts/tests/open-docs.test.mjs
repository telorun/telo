// open-docs: which checkout of the documentation site `pnpm run docs` starts.
// Run: node --test scripts/tests/*.test.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { previewCommand } from "../open-docs.mjs";

const parent = realpathSync(mkdtempSync(join(tmpdir(), "open-docs-")));
after(() => rmSync(parent, { recursive: true, force: true }));

const main = join(parent, "telo");
const worktree = join(main, "trees", "tls");
mkdirSync(main);
const git = (...args) => execFileSync("git", args, { cwd: main, stdio: "ignore" });
git("init");
git("-c", "user.name=a", "-c", "user.email=a@example.com", "commit", "--allow-empty", "-m", "a");
git("worktree", "add", worktree);

describe("open-docs", () => {
  it("says how to get the site when the main checkout has none beside it", () => {
    assert.deepEqual(previewCommand(worktree, []), {
      problem:
        "The documentation site is not at ../docs. Get it with: git clone https://github.com/telorun/docs ../docs",
    });
  });

  it("starts the site beside the main checkout with the worktree's pages and the arguments given", () => {
    mkdirSync(join(parent, "docs"));
    assert.deepEqual(previewCommand(worktree, ["--", "--port", "4410"]), {
      cwd: join(parent, "docs"),
      args: ["run", "dev", "--source", `telo=${worktree}`, "--port", "4410"],
    });
  });
});
