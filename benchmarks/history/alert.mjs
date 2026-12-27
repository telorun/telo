#!/usr/bin/env node
// Keeps the benchmark-regression GitHub issues in step with the history kept by append.mjs: opens
// one for a figure that rose, closes it on recovery. Usage: node alert.mjs --help

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { comparisonAlerts, comparisonRuns, featureCostAlerts, featureRuns } from "./alert-figures.mjs";
import { LABEL, planActions } from "./alert-issues.mjs";

const HELP = `Usage: node benchmarks/history/alert.mjs --history <dir> [options]

Reads comparison.jsonl and feature-cost.jsonl from <dir> (the benchmark-results branch, checked
out or exported) and, for each figure below, compares the newest run with the 10 runs before it
on the same CPU model (host.model). A figure alerts when the newest run is worse than the median
of those 10 by more than its threshold AND worse than every one of them. Fewer than 10 earlier
runs on that model means no alert. A feature-cost run is a block of consecutive records, ending
where the commit or measuredAt changes or a feature repeats.

  per workload  telo / node of the median CPU time per request    threshold 10%
  per workload  telo / node of the median p99 at the fixed rate   threshold 10%
  once          telo / node of the median idle resident memory over the workloads both ran   threshold 10%
  per workload  telo / node of the resident memory after the load                            threshold 10%
  once          warm run time at N = 1 (median over the features)   threshold 15%
  once          warm check time at N = 1                            threshold 15%
  per feature   warm run time above N = 1: at the largest N > 1 every run in the window
                completed, minus the same run's at N = 1            threshold: the larger of 15% of
                                                                    that cost and 5% of the N = 1 time
  per feature   warm check time above N = 1                         the same
  per feature   firstFailure at a smaller N than in every run of the window   any move

An alert opens an issue labelled "benchmark-regression", recording the baseline it opened
against, or comments on the open one for the same figure on the same CPU model; a rise on
another model opens its own issue. The runs since an issue opened are
those on its CPU model whose measuredAt is later than the issue's created_at; a record without
measuredAt is before every issue. An open issue is closed when at least 3 of them give its figure
and the median of the newest 3 is within its recorded limit, or when the history holds at least
30 runs and none of the newest 30 gives it. A feature's cost is read at the recorded N, and a
run that fails at or below that N counts as above the limit; the figures at N = 1 count a
covered feature failing at N = 1 the same way. An open issue with no recorded baseline is judged
as of each run its "Newest run:" line matches: it gets the baseline of the earliest one that
raises the figure, or is closed when none does.

  --history <dir>   Directory holding the .jsonl files (required).
  --repo <owner/name>  Repository holding the issues (default: $GITHUB_REPOSITORY).
  --subject <name>  The subject measured (default: telo).
  --baseline <name> The subject it is divided by (default: node).
  --dry-run         Print what would be opened, commented, marked and closed, and write nothing.
                    Open issues are read when a repository and $GITHUB_TOKEN are given, else
                    none are assumed.

$GITHUB_TOKEN authenticates the GitHub calls (the workflow needs permissions: issues: write).`;

/** Reads a JSON-lines file; an absent file is no history, a malformed line is an error. */
export function readHistory(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .map((text, index) => ({ text, number: index + 1 }))
    .filter(({ text }) => text.trim() !== "")
    .map(({ text, number }) => {
      let value;
      try {
        value = JSON.parse(text);
      } catch (error) {
        throw new Error(`${file} line ${number} is not JSON: ${error.message}`);
      }
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`${file} line ${number} is not a JSON object`);
      }
      return value;
    });
}

/** Carries out the planned actions through the client. */
export async function applyActions(actions, client) {
  const outcomes = [];
  for (const { type, key, number, title, body, comment } of actions) {
    if (type === "open") {
      outcomes.push({ key, action: "opened", number: await client.create({ title, body, labels: [LABEL] }) });
    } else if (type === "comment") {
      await client.comment(number, body);
      outcomes.push({ key, action: "commented", number });
    } else if (type === "mark") {
      await client.editBody(number, body);
      outcomes.push({ key, action: "marked", number });
    } else {
      await client.close(number, comment);
      outcomes.push({ key, action: "closed", number });
    }
  }
  return outcomes;
}

export function githubClient({ repo, token, fetchImpl = fetch }) {
  const api = async (method, path, payload) => {
    const response = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(payload ? { "content-type": "application/json" } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (!response.ok) {
      throw new Error(`GitHub ${method} ${path} failed (${response.status}): ${(await response.text()).trim()}`);
    }
    return response.json();
  };
  const comment = async (number, body) => {
    await api("POST", `/issues/${number}/comments`, { body });
  };
  return {
    async listOpen() {
      const found = [];
      for (let page = 1; ; page++) {
        const issues = await api("GET", `/issues?state=open&labels=${LABEL}&per_page=100&page=${page}`);
        for (const { number, body, created_at, pull_request } of issues) {
          if (!pull_request) found.push({ number, body: body ?? "", created_at });
        }
        if (issues.length < 100) return found;
      }
    },
    async create(issue) {
      return (await api("POST", "/issues", issue)).number;
    },
    comment,
    async editBody(number, body) {
      await api("PATCH", `/issues/${number}`, { body });
    },
    async close(number, body) {
      await comment(number, body);
      await api("PATCH", `/issues/${number}`, { state: "closed" });
    },
  };
}

/** Plans the issue actions for a history directory and, unless dry, carries them out. */
export async function run({ history, subject = "telo", baseline = "node", client, dryRun = false }) {
  const comparison = readHistory(join(history, "comparison.jsonl"));
  const sweeps = featureRuns(readHistory(join(history, "feature-cost.jsonl")));
  const alerts = [...comparisonAlerts(comparison, { subject, baseline }), ...featureCostAlerts(sweeps)];
  const actions = planActions({
    openIssues: client ? await client.listOpen() : [],
    alerts,
    history: { comparison: comparisonRuns(comparison), sweeps, subject, baseline },
  });
  return { alerts, actions, outcomes: client && !dryRun ? await applyActions(actions, client) : [] };
}

const describe = ({ type, key, number, title, body, comment }) => {
  if (type === "open") return `would open "${title}" for ${key}\n${body}`;
  if (type === "comment") return `would comment on #${number} for ${key}\n${body}`;
  if (type === "mark") return `would mark #${number} for ${key}\n${body}`;
  return `would close #${number} for ${key}\n${comment}`;
};

async function main() {
  const { values: opts } = parseArgs({
    options: {
      history: { type: "string" },
      repo: { type: "string" },
      subject: { type: "string", default: "telo" },
      baseline: { type: "string", default: "node" },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (opts.help) {
    console.log(HELP);
    return;
  }
  if (!opts.history) throw new Error("--history is required");
  const dryRun = opts["dry-run"];
  const repo = opts.repo ?? process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!dryRun) {
    if (!repo) throw new Error("--repo or $GITHUB_REPOSITORY is required");
    if (!token) throw new Error("$GITHUB_TOKEN is required");
  }
  const client = repo && token ? githubClient({ repo, token }) : undefined;
  if (!client) console.log("alert: no repository and token, so no open issue is assumed");
  const { alerts, actions, outcomes } = await run({
    history: opts.history,
    subject: opts.subject,
    baseline: opts.baseline,
    client,
    dryRun,
  });
  if (alerts.length === 0) console.log("alert: no regression");
  for (const alert of alerts) console.log(`alert: ${alert.key}: ${alert.detail}`);
  if (dryRun) for (const action of actions) console.log(`alert: ${describe(action)}`);
  for (const outcome of outcomes) console.log(`alert: ${outcome.action} #${outcome.number} for ${outcome.key}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`alert: ${error.message}`);
    process.exit(1);
  });
}
