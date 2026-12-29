// What `__fixtures__/github-actions.mjs` stands in for, asked of api.github.com: reads only, over
// telorun/telo's own releases. Not part of CI's `scripts/tests/*.test.mjs`.
// Run: GITHUB_TOKEN=$(gh auth token) node --test scripts/tests/live/github-actions.live.mjs

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { github, isRealFailure } from "../../release-runs.mjs";

const api = github({ repository: "telorun/telo" });

describe("api.github.com", () => {
  it("lists a workflow's runs by branch with the fields recovery reads", async () => {
    const { workflow_runs: runs } = await api("GET", "/actions/workflows/publish.yml/runs?branch=release%2F0.150&per_page=5");
    assert.ok(runs.length > 0);
    for (const run of runs) {
      assert.equal(run.head_branch, "release/0.150");
      for (const field of ["id", "status", "conclusion", "head_sha", "run_attempt", "display_title", "created_at", "html_url"]) assert.ok(field in run, field);
    }
  });

  it("shows a job that got no runner as a failed one with no step", async () => {
    // v0.150.0's Publish: the third attempt lost two macOS jobs and failed nothing else.
    const { jobs } = await api("GET", "/actions/runs/51928780129/attempts/3/jobs?per_page=30&page=1");
    const page2 = await api("GET", "/actions/runs/51928780129/attempts/3/jobs?per_page=30&page=2");
    const lost = [...jobs, ...page2.jobs].filter((job) => job.conclusion === "cancelled");
    assert.equal(lost.length, 2);
    assert.equal(isRealFailure(lost), false);
  });

  it("answers a tag's commit, and 422 for a name that is no tag", async () => {
    const refs = await api("GET", "/git/matching-refs/tags/v0.150.");
    assert.ok(refs.some(({ ref }) => ref === "refs/tags/v0.150.0"));
    const { commit, parents } = await api("GET", `/commits/${encodeURIComponent("refs/tags/v0.150.0")}`);
    assert.match(commit.message, /^chore\(release\): publish v0\.150\.0/);
    assert.equal(parents.length, 1);
    await assert.rejects(api("GET", `/commits/${encodeURIComponent("refs/tags/v0.0.0-none")}`), { status: 422 });
  });
});
