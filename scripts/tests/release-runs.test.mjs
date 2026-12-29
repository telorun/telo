// The runs a release is made of: when one is retried, when a person is told, and that a part
// is started once. Run: node --test scripts/tests/*.test.mjs
//
// `verdict` is tested directly beside the script's commands: its cases are times and counts of
// attempts, each of which would otherwise need a whole release around it.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { github, readReleases, recover, start, verdict } from "../release-runs.mjs";
import { startGitHub } from "./__fixtures__/github-actions.mjs";

const MINUTE = 60_000;
const at = (minutes) => minutes * MINUTE;
const real = (minutes) => ({ real: true, endedAt: at(minutes) });
const lost = (minutes) => ({ real: false, endedAt: at(minutes) });
const failed = (attempts, now) => verdict({ status: "completed", conclusion: "failure", attempts, now: at(now) });

describe("verdict", () => {
  it("retries a real failure after 5 and 30 minutes and stops at the third", () => {
    assert.equal(failed([real(0)], 4).state, "waiting");
    assert.equal(failed([real(0)], 5).state, "retry");
    assert.equal(failed([real(0), real(10)], 39).state, "waiting");
    assert.equal(failed([real(0), real(10)], 40).state, "retry");
    assert.deepEqual(failed([real(0), real(10), real(50)], 999), { state: "stuck", reason: "failed 3 times" });
  });

  it("does not count a lost attempt towards the three", () => {
    assert.equal(failed([real(0), lost(10), lost(30), lost(60), real(90)], 120).state, "retry");
  });

  it("waits longer after each lost attempt, up to an hour", () => {
    assert.deepEqual(failed([lost(0)], 0), { state: "waiting", reason: "got no runner", at: at(5) });
    assert.equal(failed([lost(0), lost(20)], 20).at, at(30));
    assert.equal(failed([lost(0), lost(20), lost(50), lost(100), lost(160), lost(240)], 240).at, at(300));
  });

  it("gives up on a runner after a day", () => {
    assert.equal(failed([lost(0), lost(24 * 60 - 1)], 24 * 60 + 60).state, "retry");
    assert.deepEqual(failed([lost(0), lost(24 * 60)], 9999), { state: "stuck", reason: "got no runner for a day" });
  });
});

let hub;
let api;
beforeEach(async () => {
  hub = await startGitHub();
  api = github(hub.options);
  hub.branch("release/1.1");
  hub.branch("release/1.2");
});
afterEach(() => hub.close());

const DAY = "2026-06-10T";
const now = Date.parse(`${DAY}12:00:00Z`);
const pass = () => recover({ api, now });
const publish = (sha, hour, attempts) => hub.run("publish.yml", { sha, created: `${DAY}${hour}:00:00Z`, attempts });
const cli = (tag, hour, attempts) => hub.run("cli-standalone-release.yml", { title: `Standalone CLI ${tag}`, created: `${DAY}${hour}:30:00Z`, attempts });
const extension = (tag, hour, attempts) => hub.run("vscode-release.yml", { title: `VS Code extension ${tag}`, created: `${DAY}${hour}:30:00Z`, attempts });
const ok = [["ok", `${DAY}09:00:00Z`]];
const stuck = [["fail", `${DAY}08:00:00Z`], ["fail", `${DAY}08:10:00Z`], ["fail", `${DAY}09:00:00Z`]];
const due = [["lost", `${DAY}11:00:00Z`]];
const open = () => hub.state.issues.filter((issue) => issue.state === "open").map((issue) => issue.title);

describe("recovery", () => {
  it("re-runs a part that got no runner, and leaves it alone while it runs", async () => {
    hub.tag("v1.2.0", "a");
    publish("a", "08", ok);
    const run = cli("v1.2.0", "09", due);
    await pass();
    await pass();
    assert.equal(run.attempts.length, 2);
    assert.deepEqual(open(), []);
  });

  it("opens one issue for a stuck part, and closes it once a person got it done", async () => {
    hub.tag("v1.2.0", "a");
    publish("a", "08", ok);
    const run = cli("v1.2.0", "09", stuck);
    await pass();
    await pass();
    assert.deepEqual(open(), ["v1.2.0 is incomplete"]);
    run.attempts.push({ ...run.attempts[0], conclusion: "success" });
    await pass();
    assert.equal(hub.state.issues.length, 1);
    assert.deepEqual(open(), []);
  });

  it("opens the issue it closed again, but never one a person closed", async () => {
    hub.tag("v1.2.0", "a");
    publish("a", "08", ok);
    const run = cli("v1.2.0", "09", stuck);
    await pass();
    run.attempts.push({ ...run.attempts[0], conclusion: "success" });
    await pass();
    extension("v1.2.0", "09", stuck);
    await pass();
    assert.deepEqual(open(), ["v1.2.0 is incomplete"]);
    hub.state.issues[0].state = "closed";
    await pass();
    assert.deepEqual(open(), []);
  });

  it("keeps the other runs going when GitHub cannot say what failed in one", async () => {
    hub.tag("v1.2.0", "a");
    hub.state.unreadable.add(publish("a", "08", due).id);
    const run = cli("v1.2.0", "09", due);
    const { errors } = await pass();
    assert.equal(run.attempts.length, 2);
    assert.equal(errors.length, 1);
  });

  it("does not take a release for settled because its Publish left the window", async () => {
    hub.tag("v1.2.0", "a");
    const run = publish("a", "08", stuck);
    extension("v1.2.0", "09", ok);
    await pass();
    run.created_at = "2026-05-01T00:00:00Z";
    await pass();
    assert.deepEqual(open(), ["v1.2.0 is incomplete"]);
  });

  it("keeps a telo release open until a later one published its installers", async () => {
    hub.tag("v1.2.1", "a");
    publish("a", "08", stuck);
    hub.tag("packages-1.2-1", "b");
    publish("b", "09", ok);
    await pass();
    assert.deepEqual(open(), ["v1.2.1 is incomplete"]);
    hub.tag("v1.2.2", "c", { publication: false });
    publish("c", "10", ok);
    cli("v1.2.2", "10", ok);
    await pass();
    assert.deepEqual(open(), []);
  });

  it("never re-runs a Publish that released nothing once a newer push has its own", async () => {
    const old = publish("a", "08", due);
    publish("b", "09", [["running", undefined]]);
    await pass();
    assert.equal(old.attempts.length, 1);
    assert.deepEqual(open(), []);
  });

  it("does re-run an older Publish whose tag exists", async () => {
    hub.tag("v1.2.1", "a");
    const old = publish("a", "08", due);
    publish("b", "09", ok);
    await pass();
    assert.equal(old.attempts.length, 2);
  });

  it("counts a job that ran out of time as a failure, and tells a person of a cancelled run", async () => {
    hub.tag("v1.2.0", "a");
    publish("a", "08", ok);
    const slow = cli("v1.2.0", "09", [["timeout", `${DAY}11:00:00Z`]]);
    await pass();
    assert.equal(slow.attempts.length, 2);
    assert.deepEqual(open(), []);
    extension("v1.2.0", "09", [["cancelled", `${DAY}11:00:00Z`]]);
    await pass();
    assert.deepEqual(open(), ["v1.2.0 is incomplete"]);
  });

  it("says nothing of a pending run replaced by a newer one, a frozen branch, or a part started again once done", async () => {
    hub.tag("v1.2.0", "a");
    publish("a", "08", ok);
    publish("b", "09", [["pending", undefined]]);
    publish("c", "10", ok);
    hub.run("publish.yml", { branch: "release/1.1", sha: "z", created: `${DAY}07:00:00Z`, attempts: stuck });
    cli("v1.2.0", "09", ok);
    const again = cli("v1.2.0", "10", due);
    await pass();
    assert.equal(again.attempts.length, 1);
    assert.deepEqual(open(), []);
  });

  it("keeps retrying and reporting the parts of a release whose branch a cut froze", async () => {
    hub.tag("v1.2.0", "a");
    publish("a", "08", ok);
    const run = extension("v1.2.0", "09", due);
    cli("v1.2.0", "09", stuck);
    hub.branch("release/1.3");
    await pass();
    assert.equal(run.attempts.length, 2);
    assert.deepEqual(open(), ["v1.2.0 is incomplete"]);
    run.attempts.push({ ...run.attempts[0], conclusion: "success" });
    const newer = (tag, sha, hour) => {
      hub.tag(tag, sha);
      hub.run("publish.yml", { branch: "release/1.3", sha, created: `${DAY}${hour}:00:00Z`, attempts: ok });
      hub.run("cli-standalone-release.yml", { title: `Standalone CLI ${tag}`, branch: "release/1.3", created: `${DAY}${hour}:30:00Z`, attempts: ok });
    };
    newer("v1.3.0-rc.0", "c", "10");
    await pass();
    assert.deepEqual(open(), ["v1.2.0 is incomplete"]);
    newer("v1.3.0", "d", "11");
    await pass();
    assert.deepEqual(open(), []);
  });

  it("reports, and never re-runs, a tagged Publish that failed on a frozen branch", async () => {
    hub.tag("v1.1.3", "z");
    const run = hub.run("publish.yml", { branch: "release/1.1", sha: "z", created: `${DAY}07:00:00Z`, attempts: due });
    const slow = hub.run("publish.yml", { branch: "release/1.1", sha: "y", created: `${DAY}06:00:00Z`, attempts: [["timeout", `${DAY}07:00:00Z`]] });
    await pass();
    assert.equal(run.attempts.length, 1);
    assert.equal(slow.attempts.length, 1);
    assert.deepEqual(open(), ["v1.1.3 is incomplete"]);
  });

  it("says what to check when a later release only partly stands in for a stuck Publish", async () => {
    hub.tag("packages-1.2-1", "a");
    publish("a", "08", stuck);
    await pass();
    hub.tag("v1.2.2", "b");
    publish("b", "09", ok);
    await pass();
    assert.deepEqual(open(), []);
    assert.match(hub.state.issues[0].comments[0], /by v1\.2\.2; check that no app image/);
  });

  it("reports the newest Publish when it was cancelled before it began", async () => {
    hub.tag("v1.2.0", "a");
    publish("a", "08", [["pending", undefined]]);
    await pass();
    assert.deepEqual(open(), ["v1.2.0 is incomplete"]);
  });

  it("re-runs what is due when the issues cannot be read", async () => {
    hub.tag("v1.2.0", "a");
    publish("a", "08", ok);
    const run = cli("v1.2.0", "09", due);
    hub.state.unreadable.add("issues");
    const { errors } = await pass();
    assert.equal(run.attempts.length, 2);
    assert.equal(errors.length, 1);
  });

  it("names a release by its line's tag, whichever other tags are on it", async () => {
    hub.tag("modules-1.2-1", "a");
    hub.tag("v1.2.0", "a");
    publish("a", "08", ok);
    const { releases } = await readReleases({ api, now });
    assert.deepEqual(releases.map(({ tag }) => tag), ["v1.2.0"]);
  });
});

describe("start", () => {
  const options = { part: "cli", tag: "v1.2.0", ref: "release/1.2", wait: async () => {} };
  const titles = () => hub.state.runs.map((run) => run.display_title);

  it("starts a part whose only run is of a candidate of the same version, and only once", async () => {
    cli("v1.2.0-rc.1", "08", ok);
    assert.equal((await start({ api, ...options })).started, true);
    assert.equal((await start({ api, ...options })).started, false);
    assert.deepEqual(titles(), ["Standalone CLI v1.2.0-rc.1", "Standalone CLI v1.2.0"]);
  });

  it("does not start a part again over a stuck run", async () => {
    cli("v1.2.0", "08", stuck);
    assert.equal((await start({ api, ...options })).started, false);
    assert.equal(titles().length, 1);
  });

  it("fails when the run never appears", async () => {
    hub.state.lost.add("cli-standalone-release.yml");
    await assert.rejects(start({ api, ...options }), /no run named "Standalone CLI v1\.2\.0"/);
  });
});
