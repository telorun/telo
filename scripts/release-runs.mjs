#!/usr/bin/env node
// The workflow runs a release is made of: Publish, and the parts it starts, each a run of
// its own (the standalone CLI, the app images and charts, the VS Code extension) and the
// Record release dispatch. A part's run is named `<name> <tag>`, which is how it is found.
//
// Usage (env GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL):
//   node scripts/release-runs.mjs start --part cli|apps|extension --tag T --ref release/<x.y>
//       starts the part, unless it has a run for the tag in ANY state: recovery retries a
//       failed one, and a second run of the CLI would rebuild and re-sign a release.
//   node scripts/release-runs.mjs recover
//       one pass over the last week's runs of every release branch: re-runs the failed jobs of
//       each run that is due, and keeps one issue per release open while a run of it needs a
//       person. Idempotent.
//   node scripts/release-runs.mjs status [--tag T]
//       prints the state of each of those releases' runs, and changes nothing.
//
// A job GitHub never gave a runner has run no step. An attempt lost only to that is retried
// for a day; one in which a failed job ran is a real failure, of which a run gets three.

import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const MINUTE = 60_000;
const LOST_DELAYS = [5, 10, 20, 40, 60];
const LOST_WINDOW = 24 * 60 * MINUTE;
const FAILURE_DELAYS = [5, 30];
const MAX_FAILURES = 3;
// GitHub refuses the 51st attempt of a run.
const MAX_ATTEMPTS = 50;
const LOOK_BACK = 7 * 24 * 60 * MINUTE;
const BOT = "github-actions[bot]";
const RELEASE_BRANCH = /^release\/(\d+)\.(\d+)$/;

/** `name` is the run's title before the tag; Publish's title is its commit's. */
export const WORKFLOWS = {
  publish: { file: "publish.yml", label: "Publish" },
  cli: { file: "cli-standalone-release.yml", label: "Standalone CLI", name: "Standalone CLI" },
  apps: { file: "publish-docker.yml", label: "App images and charts", name: "Docker images (apps)", inputs: { images: "apps" } },
  extension: { file: "vscode-release.yml", label: "VS Code extension", name: "VS Code extension" },
  record: { file: "record-release.yml", label: "Record release", name: "Record release" },
};
const STARTED = ["cli", "apps", "extension"];

/** The tag a run's title names, or undefined for a title that is not `<name> <tag>`. */
export function tagOf(part, title) {
  const { name } = WORKFLOWS[part];
  const tag = name && title.startsWith(`${name} `) ? title.slice(name.length + 1) : undefined;
  return tag && /^\S+$/.test(tag) ? tag : undefined;
}

const failedJobs = (jobs) => jobs.filter((job) => !["success", "skipped", "neutral", null].includes(job.conclusion));

/** Whether a failed job of `jobs` ran a step. */
export const isRealFailure = (jobs) => failedJobs(jobs).some((job) => job.steps.length > 0);

/**
 * What a run needs. `attempts` holds, oldest first, `{ real, endedAt }` of each failed attempt
 * (`endedAt` in ms) and is read for a failed run only.
 *
 *   done | running | retry (due now) | waiting (due `at`) | stuck (`reason`, a person's turn)
 *
 * Beside these a run is `unread` when GitHub would not say what failed, and `superseded`.
 */
export function verdict({ status, conclusion, attempts = [], now }) {
  if (status !== "completed") return { state: "running" };
  if (["success", "skipped", "neutral"].includes(conclusion)) return { state: "done" };
  if (conclusion !== "failure" && conclusion !== "timed_out") return { state: "stuck", reason: conclusion === "cancelled" ? "was cancelled" : `ended ${conclusion}` };
  const failures = attempts.filter((attempt) => attempt.real).length;
  if (failures >= MAX_FAILURES) return { state: "stuck", reason: `failed ${failures} times` };
  if (attempts.length >= MAX_ATTEMPTS) return { state: "stuck", reason: `reached GitHub's limit of ${MAX_ATTEMPTS} attempts` };
  const last = attempts.at(-1);
  let wait;
  if (last.real) wait = FAILURE_DELAYS[failures - 1];
  else {
    const lost = attempts.slice(attempts.findLastIndex((attempt) => attempt.real) + 1);
    if (last.endedAt - lost[0].endedAt >= LOST_WINDOW) return { state: "stuck", reason: "got no runner for a day" };
    wait = LOST_DELAYS[Math.min(lost.length, LOST_DELAYS.length) - 1];
  }
  const at = last.endedAt + wait * MINUTE;
  const why = last.real ? `failed ${failures} of ${MAX_FAILURES} times` : "got no runner";
  return at <= now ? { state: "retry", reason: why } : { state: "waiting", reason: why, at };
}

/** The tag a release is called by, of those on its commit: the line's own, else packages, else modules. */
const nameTag = (tags) => ["v", "packages-", "modules-"].flatMap((prefix) => tags.filter((tag) => tag.startsWith(prefix)))[0];

/**
 * The runs of each release: `[{ commit, branch, tag?, runs }]`, newest first. A Publish
 * run belongs to the commit it ran at and a part to its tag's release commit (`commitOf`), which are
 * the same commit. Only a release whose Publish run is among `runs` is answered: without it, what
 * is left says nothing of the release. `complete` is false when some tag could not be read.
 *
 * A run that is not done is `superseded` when nobody needs it any more:
 *  - Publish at a commit no tag names, once a newer Publish of the branch exists, which releases
 *    what it did not and rebuilds the release PR, or once the branch is frozen (not `live`);
 *  - a stuck part, once a later release, of this branch or a newer one, has that part done (a
 *    candidate counts only for a candidate);
 *  - a stuck Publish, once a later release has done what replaces it: the standalone CLI for a
 *    telo release (its signed GitHub Release and its record), Publish itself for any other. What
 *    else it would have started cannot be seen here, so the reason says to check it.
 */
export function releasesOf({ runs, commitOf, live, complete = true }) {
  const tagsAt = new Map();
  for (const [tag, commit] of commitOf) tagsAt.set(commit, [...(tagsAt.get(commit) ?? []), tag]);
  const releases = new Map();
  for (const run of [...runs].sort((a, b) => a.createdAt - b.createdAt)) {
    const commit = run.part === "publish" ? run.sha : commitOf.get(run.tag);
    if (!commit) continue;
    if (!releases.has(commit)) releases.set(commit, { commit, branch: run.branch, tag: nameTag(tagsAt.get(commit) ?? []), runs: new Map() });
    const held = releases.get(commit).runs;
    // The newest run of a part is its state, unless an earlier one did it: a run started again
    // over a finished part is refused, and takes nothing back.
    if (held.get(run.part)?.verdict.state !== "done") held.set(run.part, { ...run });
  }
  const listed = [...releases.values()].filter(({ runs: held }) => held.has("publish")).map((release) => ({ ...release, runs: [...release.runs.values()] }));
  const publishOf = (release) => release.runs.find((run) => run.part === "publish");
  for (const release of listed) release.branch = publishOf(release).branch;
  const has = (release, part) => release.runs.some((run) => run.part === part && run.verdict.state === "done");
  // A candidate moves neither telo.sh nor the Marketplace, so it stands in for no final.
  const candidate = (release) => release.tag.includes("-rc.");
  const laterWith = (release, part) =>
    listed.find((other) => other.tag !== undefined && (candidate(release) || !candidate(other)) && publishOf(other).createdAt > publishOf(release).createdAt && has(other, part));
  const verdicts = new Map();
  for (const release of listed) {
    for (const run of release.runs) {
      const { state } = run.verdict;
      if (state === "done" || state === "running") continue;
      if (run.part === "publish" && release.tag === undefined) {
        const newer = listed.some((other) => other.branch === release.branch && publishOf(other).createdAt > run.createdAt);
        if (!complete) verdicts.set(run, { state: "unread", reason: "whether a tag names its commit could not be read" });
        else if (newer || release.branch !== live) verdicts.set(run, { state: "superseded" });
        continue;
      }
      if (state !== "stuck") continue;
      const later = laterWith(release, run.part === "publish" && release.tag.startsWith("v") ? "cli" : run.part);
      if (!later) continue;
      const unseen = run.part === "publish" && !["apps", "extension"].every((part) => has(later, part));
      verdicts.set(run, { state: "superseded", reason: `by ${later.tag}${unseen ? "; check that no app image, chart or extension version only this release moved is missing" : ""}` });
    }
  }
  for (const [run, superseded] of verdicts) run.verdict = superseded;
  return listed.reverse();
}

const marker = (commit) => `<!-- release-runs:${commit} -->`;
// In the body of an issue recovery itself closed, which it may open again; one a person closed stays closed.
const SETTLED = "<!-- release-runs:settled -->";

export function table(release) {
  const rows = release.runs.map(({ part, attempt, url, verdict: { state, reason, at } }) => {
    const note = [reason, at && `next attempt after ${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`];
    return `| [${WORKFLOWS[part].label}](${url}) | ${state} | ${attempt} | ${note.filter(Boolean).join("; ")} |`;
  });
  return ["| Part | State | Attempt | |", "|---|---|---|---|", ...rows].join("\n");
}

const nameOf = (release) => release.tag ?? `${release.branch} at ${release.commit.slice(0, 9)}`;

export function issueBody(release) {
  return [
    `${nameOf(release)} is incomplete: a part of it will not be retried again.`,
    "",
    table(release),
    "",
    "Fix the cause, then re-run the failed jobs of the run (RELEASING.md, Recovery). Within a week of its Publish, this issue closes by itself once every part is done or a later release has done it; after that, close it by hand.",
    "",
    marker(release.commit),
  ].join("\n");
}

/** `{ action: open | reopen | update | close | none, issue? }` for a release and the issues the bot made. */
export function issueAction({ release, issues, complete = true }) {
  const issue = issues.find((made) => made.user.login === BOT && made.body?.includes(marker(release.commit)));
  const stuck = release.runs.some((run) => run.verdict.state === "stuck");
  const settled = complete && release.runs.every((run) => ["done", "superseded"].includes(run.verdict.state));
  if (stuck && !issue) return { action: "open" };
  if (issue?.state !== "open") return stuck && issue.body.includes(SETTLED) ? { action: "reopen", issue } : { action: "none" };
  if (settled) return { action: "close", issue };
  return issue.body === issueBody(release) ? { action: "none" } : { action: "update", issue };
}

export function github({ token = process.env.GITHUB_TOKEN, repository = process.env.GITHUB_REPOSITORY, url = process.env.GITHUB_API_URL ?? "https://api.github.com" } = {}) {
  if (!token || !repository) throw new Error("GITHUB_TOKEN and GITHUB_REPOSITORY are required.");
  return async (method, path, body) => {
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(`${url}/repos/${repository}${path}`, {
        method,
        body: body && JSON.stringify(body),
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
      });
      if (response.ok) return response.status === 204 ? undefined : await response.json().catch(() => undefined);
      const text = await response.text();
      // A read is asked again; a write that may have landed is left to the next pass.
      if (method !== "GET" || response.status < 500 || attempt === 3) {
        throw Object.assign(new Error(`${method} ${path}: ${response.status} ${text.slice(0, 200)}`), { status: response.status });
      }
      await delay(attempt * 500);
    }
  };
}

async function pages(api, path, { key, size = 100 } = {}) {
  const all = [];
  for (let page = 1; ; page++) {
    const answer = await api("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=${size}&page=${page}`);
    const items = key ? answer[key] : answer;
    all.push(...items);
    if (items.length < size) return all;
  }
}

/** Start `part` for `tag`. Fails unless the run becomes visible, so a lost dispatch is seen. */
export async function start({ api, part, tag, ref, wait = delay }) {
  const { file, name, inputs } = WORKFLOWS[part];
  const find = async () => {
    const { workflow_runs: runs } = await api("GET", `/actions/workflows/${file}/runs?event=workflow_dispatch&branch=${encodeURIComponent(ref)}&per_page=100`);
    return runs.find((run) => run.display_title === `${name} ${tag}`);
  };
  const held = await find();
  if (held) return { started: false, url: held.html_url };
  await api("POST", `/actions/workflows/${file}/dispatches`, { ref, inputs: { ...inputs, tag } });
  for (let look = 0; look < 12; look++) {
    await wait(5000);
    const run = await find();
    if (run) return { started: true, url: run.html_url };
  }
  throw new Error(`${file} was dispatched for ${tag}, but no run named "${name} ${tag}" appeared within a minute.`);
}

/** The jobs of one attempt. GitHub answers 502 to a long page of a large attempt, so pages are short. */
const jobsOf = (api, run, attempt) => pages(api, `/actions/runs/${run.id}/attempts/${attempt}/jobs`, { key: "jobs", size: 30 });

/** GitHub ends a run whose job ran out of time as `cancelled`; only the job's annotation says so. */
async function ranOutOfTime(api, jobs) {
  for (const job of failedJobs(jobs).filter((failed) => failed.steps.length > 0)) {
    const annotations = await api("GET", `/check-runs/${job.id}/annotations`);
    if (annotations.some(({ message }) => /exceeded the maximum execution time/.test(message))) return true;
  }
  return false;
}

/** The verdict on a run as the API lists it, or undefined for one that never was: a pending run
 *  (it has no job) GitHub cancelled for a newer one (`replaced`). */
async function judge(api, run, { now, replaced, frozen }) {
  let { conclusion } = run;
  if (run.status === "completed" && conclusion === "cancelled") {
    const jobs = await jobsOf(api, run, run.run_attempt);
    if (jobs.length === 0 && replaced) return undefined;
    if (await ranOutOfTime(api, jobs)) conclusion = "timed_out";
  }
  // Publish alone refuses to run on a frozen branch; the parts it started still can.
  if (frozen && run.status === "completed" && ["failure", "timed_out"].includes(conclusion)) {
    return { state: "stuck", reason: "failed, and its branch is frozen" };
  }
  const attempts = [];
  if (run.status === "completed" && ["failure", "timed_out"].includes(conclusion)) {
    for (let n = 1; n <= run.run_attempt; n++) {
      const jobs = await jobsOf(api, run, n);
      const ended = jobs.map((job) => Date.parse(job.completed_at)).filter(Number.isFinite);
      attempts.push({ real: isRealFailure(jobs), endedAt: ended.length > 0 ? Math.max(...ended) : Date.parse(run.updated_at) });
    }
  }
  return verdict({ status: run.status, conclusion, attempts, now });
}

/** The live release branch, the newest; an older one is frozen. */
async function liveBranch(api) {
  const refs = await api("GET", "/git/matching-refs/heads/release/");
  const lines = refs.map(({ ref }) => RELEASE_BRANCH.exec(ref.slice("refs/heads/".length))).filter(Boolean);
  return lines.sort((a, b) => b[1] - a[1] || b[2] - a[2])[0]?.[0];
}

/** Adds to `commitOf` the release commit of every release tag of `line`. */
async function readTags(api, line, commitOf, errors) {
  for (const prefix of [`v${line}.`, `packages-${line}-`, `modules-${line}-`]) {
    try {
      for (const { ref } of await api("GET", `/git/matching-refs/tags/${prefix}`)) {
        const { sha, commit, parents } = await api("GET", `/commits/${encodeURIComponent(ref)}`);
        // A tag names the release's publication commit, a child of the commit Publish ran at.
        commitOf.set(ref.slice("refs/tags/".length), commit.message.startsWith("chore(release): publish ") ? parents[0].sha : sha);
      }
    } catch (error) {
      errors.push(error.message);
    }
  }
}

/** `{ releases, complete, errors }`. What could not be read is in `errors` and decides nothing: its
 *  run is `unread`, and no issue is closed while a list or a tag is missing. */
export async function readReleases({ api, now }) {
  const live = await liveBranch(api);
  const errors = [];
  const listed = [];
  const since = encodeURIComponent(`>=${new Date(now - LOOK_BACK).toISOString()}`);
  for (const [part, { file }] of Object.entries(WORKFLOWS)) {
    try {
      const all = await pages(api, `/actions/workflows/${file}/runs?created=${since}`, { key: "workflow_runs" });
      for (const run of all) {
        if (!RELEASE_BRANCH.test(run.head_branch) && part !== "record") continue;
        const replaced = all.some((other) => other.head_branch === run.head_branch && other.created_at > run.created_at);
        listed.push({ part, run, tag: tagOf(part, run.display_title), replaced });
      }
    } catch (error) {
      errors.push(error.message);
    }
  }
  const commitOf = new Map();
  const lines = new Set(listed.map(({ run }) => RELEASE_BRANCH.exec(run.head_branch)?.[0].slice("release/".length)).filter(Boolean));
  for (const line of lines) await readTags(api, line, commitOf, errors);
  const complete = errors.length === 0;
  const runs = [];
  for (const { part, run, tag, replaced } of listed) {
    if (part !== "publish" && !commitOf.has(tag)) continue;
    let judged;
    try {
      judged = await judge(api, run, { now, replaced, frozen: part === "publish" && run.head_branch !== live });
    } catch (error) {
      errors.push(error.message);
      judged = { state: "unread", reason: "GitHub did not say what failed" };
    }
    if (!judged) continue;
    runs.push({ id: run.id, part, tag, branch: run.head_branch, sha: run.head_sha, attempt: run.run_attempt, url: run.html_url, createdAt: Date.parse(run.created_at), verdict: judged });
  }
  return { releases: releasesOf({ runs, commitOf, live, complete }), complete, errors };
}

/** One recovery pass. Everything that can be handled is, whatever failed beside it; then it throws. */
export async function recover({ api, now }) {
  const { releases, complete, errors } = await readReleases({ api, now });
  const attempt = async (release, action) => {
    try {
      await action();
    } catch (error) {
      errors.push(`${nameOf(release)}: ${error.message}`);
    }
  };
  // Every re-run is asked for before the first issue is read, so a failure there costs no retry.
  for (const release of releases) {
    for (const run of release.runs.filter((r) => r.verdict.state === "retry")) {
      await attempt(release, async () => {
        await api("POST", `/actions/runs/${run.id}/rerun-failed-jobs`);
        console.log(`${nameOf(release)}: re-running the failed jobs of ${WORKFLOWS[run.part].label} (${run.verdict.reason}).`);
      });
    }
  }
  let issues;
  try {
    const since = new Date(now - 2 * LOOK_BACK).toISOString();
    issues = (await pages(api, `/issues?state=all&since=${since}`)).filter((issue) => !issue.pull_request);
  } catch (error) {
    errors.push(error.message);
    return { releases, errors };
  }
  for (const release of releases) {
    await attempt(release, async () => {
      const { action, issue } = issueAction({ release, issues, complete });
      const text = { title: `${nameOf(release)} is incomplete`, body: issueBody(release) };
      if (action === "open") await api("POST", "/issues", text);
      if (action === "update") await api("PATCH", `/issues/${issue.number}`, text);
      if (action === "reopen") await api("PATCH", `/issues/${issue.number}`, { ...text, state: "open" });
      if (action === "close") {
        await api("POST", `/issues/${issue.number}/comments`, { body: `Every part is done or superseded.\n\n${table(release)}` });
        await api("PATCH", `/issues/${issue.number}`, { state: "closed", state_reason: "completed", body: `${text.body}\n${SETTLED}` });
      }
    });
  }
  return { releases, errors };
}

function print(releases) {
  const text = releases.map((release) => `### ${nameOf(release)}\n\n${table(release)}\n`).join("\n") || "No Publish run of such a release in the last week.\n";
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { part: { type: "string", multiple: true }, tag: { type: "string" }, ref: { type: "string" } },
  });
  const [command] = positionals;
  const api = github();
  if (command === "start") {
    if (!values.tag || !values.ref || !values.part?.every((part) => STARTED.includes(part))) {
      throw new Error(`start takes --tag, --ref and one or more --part (${STARTED.join(", ")}).`);
    }
    const errors = [];
    for (const part of values.part) {
      try {
        const { started, url } = await start({ api, part, tag: values.tag, ref: values.ref });
        console.log(`${WORKFLOWS[part].label}: ${started ? "started" : "already has a run"} ${url}`);
      } catch (error) {
        errors.push(error.message);
      }
    }
    if (errors.length > 0) throw new Error(errors.join("\n"));
    return;
  }
  if (command !== "recover" && command !== "status") throw new Error("usage: release-runs.mjs start | recover | status");
  const now = Date.now();
  const { releases, errors } = command === "recover" ? await recover({ api, now }) : await readReleases({ api, now });
  const tags = new Map();
  if (values.tag) await readTags(api, /\d+\.\d+/.exec(values.tag)?.[0], tags, errors);
  print(values.tag ? releases.filter((release) => release.commit === tags.get(values.tag)) : releases);
  if (errors.length > 0) throw new Error(errors.join("\n"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    for (const line of `${error instanceof Error ? error.message : error}`.split("\n")) console.error(`::error::release-runs: ${line}`);
    process.exit(1);
  });
}
