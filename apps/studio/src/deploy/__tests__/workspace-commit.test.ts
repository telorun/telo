import { describe, expect, it } from "vitest";

import { commitOf, dirtyWords, provenanceOf } from "../workspace-commit";

const git = { repository: true, commit: "a".repeat(40), remote: "https://example.com/acme/app.git", dirty: [] as string[], dirtyTotal: 0, ignoredFiles: 2 };

describe("where a workspace's code comes from", () => {
  it("records the commit of a clean desktop folder, and shows a browser workspace as not from git", () => {
    expect(provenanceOf(commitOf(git), "api")).toEqual({ repository: git.remote, commit: git.commit, gitIgnoredFiles: 2, path: "api" });
    expect(commitOf(null)).toEqual({ state: "browser" });
    expect(provenanceOf(commitOf(null), "api")).toEqual({ path: "api" });
    expect(commitOf({ ...git, repository: false, commit: null })).toEqual({ state: "no-repository" });
  });

  it("refuses a dirty folder, naming the files and how many more", () => {
    const dirty = commitOf({ ...git, dirty: ["telo.yaml", "src/a.ts"], dirtyTotal: 3 });
    expect(dirty.state).toBe("dirty");
    expect(dirtyWords(dirty as Extract<typeof dirty, { state: "dirty" }>)).toBe(
      "3 files are not fixed by the commit, so the deployment would not be what the commit says. Commit or discard the changes, then deploy again.\n  telo.yaml\n  src/a.ts\n  and 1 more",
    );
  });
});
