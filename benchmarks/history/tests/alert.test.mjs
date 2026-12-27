import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { githubClient, run } from "../alert.mjs";

const spread = (median) => ({ median, min: median, max: median, cv: 0 });

const MB = 1e6;

const HOUR = 3_600_000;
// Run `index` of the history is measured on day `index`.
const measuredAt = (index) => new Date(Date.UTC(2026, 0, 1) + index * 24 * HOUR).toISOString();
// GitHub stamps an issue after the run that raised it.
const openedAfter = (instant) => new Date(Date.parse(instant) + HOUR).toISOString();

function comparisonRun(
  index,
  { teloCpu = 1, teloP99 = 10, model = "test cpu", teloIdle = 300, teloAfter = 700, teloPeak = 800, extra = [] } = {},
) {
  const result = (workload, subject, cpu, p99, rss) => ({
    workload,
    subject,
    cpuPerRequestMs: spread(cpu),
    p99Ms: spread(p99),
    rssBytes: rss && { idle: rss.idle * MB, peak: rss.peak * MB, after: rss.after * MB },
  });
  const telo = { idle: teloIdle, peak: teloPeak, after: teloAfter };
  const node = { idle: 90, peak: 120, after: 110 };
  const both = (workload) => [
    result(workload, "telo", teloCpu * (1 + (index % 3) / 100), teloP99, telo),
    result(workload, "node", 0.5, 5, node),
  ];
  return {
    commit: `c${index}`,
    measuredAt: measuredAt(index),
    teloVersion: "0.1.0",
    host: { model },
    workloadResults: [...both("leads"), ...extra.flatMap(both)],
  };
}

function featureRun(index, { limit, sizes = [1, 2, 4, 8], runMs = 100, model = "test cpu" } = {}) {
  return {
    commit: `c${index}`,
    measuredAt: measuredAt(index),
    host: { model },
    feature: "forEachIterations",
    sizes: sizes.map((n) => ({ n, runWarmMs: spread(runMs + n), checkWarmMs: spread(50 + n) })),
    ...(limit ? { firstFailure: { n: limit, code: "ERR_BENCHMARK_BOOT_FAILED", message: "hung" } } : {}),
  };
}

function history(files) {
  const directory = mkdtempSync(join(tmpdir(), "benchmark-alert-"));
  for (const [name, records] of Object.entries(files)) {
    writeFileSync(join(directory, name), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  }
  return directory;
}

function fakeClient(existing = []) {
  const issues = existing.map((issue) => ({ state: "open", comments: [], ...issue }));
  const byNumber = (number) => issues.find((i) => i.number === number);
  return {
    issues,
    // The tracker's own clock, which stamps the issues it creates.
    now: measuredAt(0),
    async listOpen() {
      return issues
        .filter((i) => i.state === "open")
        .map(({ number, body, created_at }) => ({ number, body, created_at }));
    },
    async create(issue) {
      const number = Math.max(0, ...issues.map((i) => i.number)) + 1;
      issues.push({ ...issue, number, created_at: this.now, state: "open", comments: [] });
      return number;
    },
    async comment(number, body) {
      byNumber(number).comments.push(body);
    },
    async editBody(number, body) {
      byNumber(number).body = body;
    },
    async close(number, comment) {
      byNumber(number).comments.push(comment);
      byNumber(number).state = "closed";
    },
  };
}

const check = async (files, client = fakeClient()) => {
  const newest = Object.values(files).flat().map((record) => record.measuredAt).filter(Boolean).sort().at(-1);
  if (newest) client.now = openedAfter(newest);
  const directory = history(files);
  try {
    return { client, ...(await run({ history: directory, subject: "telo", baseline: "node", client })) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const steady = (count) => Array.from({ length: count }, (_, i) => comparisonRun(i));

test("a 15% CPU-per-request regression opens one issue, and a repeat comments on it", async () => {
  const records = [...steady(10), comparisonRun(10, { teloCpu: 1.15 })];
  const first = await check({ "comparison.jsonl": records });
  assert.equal(first.client.issues.length, 1);
  assert.deepEqual(first.client.issues[0].labels, ["benchmark-regression"]);
  assert.match(first.client.issues[0].title, /leads telo\/node CPU time per request/);

  const second = await check({ "comparison.jsonl": records }, first.client);
  assert.equal(second.client.issues.length, 1);
  assert.equal(second.client.issues[0].comments.length, 1);
  assert.deepEqual(second.outcomes, [{ key: "comparison/leads/cpu-per-request", action: "commented", number: 1 }]);
});

test("a feature whose limit rises from 8 to 16 opens nothing", async () => {
  const records = [
    ...Array.from({ length: 10 }, (_, i) => featureRun(i, { limit: 8, sizes: [1, 2, 4] })),
    featureRun(10, { limit: 16, sizes: [1, 2, 4, 8] }),
  ];
  const result = await check({ "feature-cost.jsonl": records });
  assert.equal(result.client.issues.length, 0);
});

test("a feature whose limit falls from 16 to 8 opens an issue", async () => {
  const records = [
    ...Array.from({ length: 10 }, (_, i) => featureRun(i, { limit: 16, sizes: [1, 2, 4, 8] })),
    featureRun(10, { limit: 8, sizes: [1, 2, 4] }),
  ];
  const result = await check({ "feature-cost.jsonl": records });
  assert.deepEqual(result.alerts.map((a) => a.key), ["feature-cost/forEachIterations/limit"]);
});

test("fewer than 10 earlier runs opens nothing", async () => {
  const result = await check({ "comparison.jsonl": [...steady(9), comparisonRun(9, { teloCpu: 2 })] });
  assert.equal(result.client.issues.length, 0);
});

test("a run slower only than runs on another CPU model opens nothing", async () => {
  const records = [...steady(10), comparisonRun(10, { teloCpu: 1.5, model: "slow cpu" })];
  const result = await check({ "comparison.jsonl": records });
  assert.equal(result.client.issues.length, 0);
});

test("runs on other CPU models do not count towards the window", async () => {
  const fast = steady(10);
  const slow = Array.from({ length: 9 }, (_, i) => comparisonRun(i, { teloCpu: 1.5, model: "slow cpu" }));
  const records = [...fast.slice(0, 5), ...slow, ...fast.slice(5), comparisonRun(10, { teloCpu: 2, model: "slow cpu" })];
  const result = await check({ "comparison.jsonl": records });
  assert.equal(result.client.issues.length, 0);
});

test("a regression on one CPU model is judged against that model's runs alone", async () => {
  const interleaved = Array.from({ length: 10 }, (_, i) => [
    comparisonRun(i),
    comparisonRun(i, { teloCpu: 0.5, model: "fast cpu" }),
  ]).flat();
  const records = [...interleaved, comparisonRun(10, { teloCpu: 1.15 })];
  const result = await check({ "comparison.jsonl": records });
  assert.deepEqual(result.alerts.map((a) => a.key), ["comparison/leads/cpu-per-request"]);
  assert.match(result.alerts[0].detail, /previous 10 runs on test cpu/);
});

test("a rise on a second CPU model opens its own issue, which outlives the first model's recovery", async () => {
  const other = (index, options) => comparisonRun(index, { model: "other cpu", ...options });
  const records = [...steady(10), ...Array.from({ length: 10 }, (_, i) => other(10 + i))];
  records.push(comparisonRun(20, { teloCpu: 1.15 }));
  const { client } = await check({ "comparison.jsonl": records });
  records.push(other(21, { teloCpu: 1.15 }));
  await check({ "comparison.jsonl": records }, client);
  records.push(comparisonRun(22), comparisonRun(23), comparisonRun(24));
  await check({ "comparison.jsonl": records }, client);
  assert.deepEqual(
    client.issues.map((i) => [i.state, i.title]),
    [
      ["closed", "Benchmark regression: leads telo/node CPU time per request on test cpu"],
      ["open", "Benchmark regression: leads telo/node CPU time per request on other cpu"],
    ],
  );
});

test("a feature slower only than runs on another CPU model opens nothing", async () => {
  const records = [
    ...Array.from({ length: 10 }, (_, i) => featureRun(i)),
    featureRun(10, { runMs: 200, model: "slow cpu" }),
  ];
  const result = await check({ "feature-cost.jsonl": records });
  assert.equal(result.client.issues.length, 0);
});

test("a malformed history line fails with its file and line", async () => {
  const directory = mkdtempSync(join(tmpdir(), "benchmark-alert-"));
  try {
    writeFileSync(join(directory, "comparison.jsonl"), `${JSON.stringify(comparisonRun(0))}\n{oops\n`);
    await assert.rejects(run({ history: directory, subject: "telo", baseline: "node" }), /comparison\.jsonl line 2 is not JSON/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a failed GitHub call fails with the status and the answer", async () => {
  const client = githubClient({
    repo: "o/r",
    token: "t",
    fetchImpl: async () => ({ ok: false, status: 403, text: async () => "forbidden" }),
  });
  await assert.rejects(client.listOpen(), /GitHub GET .* failed \(403\): forbidden/);
});

test("a rise of idle memory opens one issue for every workload, not one per workload", async () => {
  const run = (index, options) => comparisonRun(index, { extra: ["ping"], ...options });
  const records = [...Array.from({ length: 10 }, (_, i) => run(i)), run(10, { teloIdle: 345 })];
  const result = await check({ "comparison.jsonl": records });
  assert.deepEqual(result.alerts.map((a) => a.key), ["comparison/rss-idle"]);
});

test("a rise of memory after the load opens one issue per workload", async () => {
  const run = (index, options) => comparisonRun(index, { extra: ["ping"], ...options });
  const records = [...Array.from({ length: 10 }, (_, i) => run(i)), run(10, { teloAfter: 800 })];
  const result = await check({ "comparison.jsonl": records });
  assert.deepEqual(result.alerts.map((a) => a.key), ["comparison/leads/rss-after-load", "comparison/ping/rss-after-load"]);
});

test("a rise of peak memory alone opens nothing", async () => {
  const records = [...steady(10), comparisonRun(10, { teloPeak: 1200 })];
  const result = await check({ "comparison.jsonl": records });
  assert.equal(result.client.issues.length, 0);
});

test("a workload with no rate has no memory figures and opens nothing", async () => {
  const unrated = (index) => {
    const record = comparisonRun(index, { teloIdle: index === 10 ? 600 : 300 });
    for (const result of record.workloadResults) result.rssBytes = null;
    return record;
  };
  const result = await check({ "comparison.jsonl": Array.from({ length: 11 }, (_, i) => unrated(i)) });
  assert.equal(result.client.issues.length, 0);
});

test("a workload new to the history alerts nothing until 10 earlier runs have it", async () => {
  const records = [
    ...steady(10),
    ...Array.from({ length: 9 }, (_, i) => comparisonRun(10 + i, { extra: ["validatedResponse"] })),
    comparisonRun(19, { extra: ["validatedResponse"], teloCpu: 2, teloAfter: 2000 }),
  ];
  const result = await check({ "comparison.jsonl": records });
  assert.deepEqual(result.alerts.map((a) => a.key).filter((key) => key.includes("validatedResponse")), []);
});

// One sweep over several features, each given its warm time at N = 1 and its cost above that at N = 8.
function sweep(index, { startup = 1000, costs = {}, model = "test cpu" } = {}) {
  const jitter = index % 3;
  return ["alpha", "beta", "gamma"].map((feature) => {
    const { run = 200, check = 200 } = costs[feature] ?? {};
    const at = (n, runCost, checkCost) => ({
      n,
      runWarmMs: spread(startup + jitter + runCost),
      checkWarmMs: spread(startup + jitter + checkCost),
    });
    const commit = `c${index}`;
    const sizes = [at(1, 0, 0), at(8, run, check)];
    return { commit, measuredAt: measuredAt(index), teloVersion: "0.1.0", host: { model }, feature, sizes };
  });
}

const sweeps = (from, count, options) => Array.from({ length: count }, (_, i) => sweep(from + i, options)).flat();
const openKeys = (client) =>
  client.issues.filter((i) => i.state === "open").map((i) => /benchmark-regression: (\S+)/.exec(i.body)[1]);
const slow = { costs: { alpha: { run: 500 } } };

test("a rise of the time at N = 1 alone opens one issue for run and one for check", async () => {
  const records = [...sweeps(0, 10), ...sweep(10, { startup: 1300 })];
  const result = await check({ "feature-cost.jsonl": records });
  assert.deepEqual(openKeys(result.client), ["feature-cost/n1/run", "feature-cost/n1/check"]);
});

test("a small rise of a tiny cost above N = 1 opens nothing", async () => {
  const tiny = (run) => ({ costs: { alpha: { run, check: 5 } } });
  const records = [...sweeps(0, 10, tiny(5)), ...sweep(10, tiny(40))];
  const result = await check({ "feature-cost.jsonl": records });
  assert.deepEqual(result.client.issues, []);
});

test("a rise of one feature's cost above N = 1 opens exactly one issue", async () => {
  const result = await check({ "feature-cost.jsonl": [...sweeps(0, 10), ...sweep(10, slow)] });
  assert.deepEqual(openKeys(result.client), ["feature-cost/alpha/run"]);
  assert.equal(result.client.issues[0].title, "Benchmark regression: alpha cost above N = 1 in warm telo run on test cpu");
});

const opened = async (records) => (await check({ "feature-cost.jsonl": records })).client;

test("one good night does not close an issue, a median of three within the limit does", async () => {
  const records = [...sweeps(0, 10), ...sweep(10, slow)];
  const client = await opened(records);

  records.push(...sweeps(11, 2, slow), ...sweep(13));
  await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(openKeys(client), ["feature-cost/alpha/run"]);

  records.push(...sweep(14));
  await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(openKeys(client), []);
  assert.equal(
    client.issues[0].comments.at(-1),
    "Recovered: the median of the last 3 runs on test cpu is 200.0 ms, at or below the limit 250.1 ms (baseline 200.0 ms). " +
      "Newest run: commit c14, telo 0.1.0, host test cpu.",
  );
});

test("a regression the window has absorbed stays open, with no further comment", async () => {
  const records = [...sweeps(0, 10), ...sweep(10, slow)];
  const client = await opened(records);
  records.push(...sweeps(11, 15, slow));
  const result = await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(result.outcomes, []);
  assert.deepEqual(openKeys(client), ["feature-cost/alpha/run"]);
});

test("good runs on another CPU model do not close an issue", async () => {
  const records = [...sweeps(0, 10), ...sweep(10, slow)];
  const client = await opened(records);
  records.push(...sweeps(11, 5, { model: "other cpu" }));
  await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(openKeys(client), ["feature-cost/alpha/run"]);
});

const legacy = (number, key, index) => ({
  number,
  created_at: openedAfter(measuredAt(index)),
  body: `Old text.\n\nNewest run: commit c${index}, telo 0.1.0, host test cpu.\n\n<!-- benchmark-regression: ${key} -->`,
});

test("an issue with no baseline that still alerts gets one, and one that was only startup is closed", async () => {
  const records = [...sweeps(0, 10), ...sweep(10, { startup: 1300, ...slow })];
  const client = fakeClient([legacy(1, "feature-cost/alpha/run", 10), legacy(2, "feature-cost/beta/run", 10)]);
  await check({ "feature-cost.jsonl": records }, client);

  const [alerting, startup] = client.issues;
  assert.equal(alerting.state, "open");
  assert.match(alerting.body, /<!-- benchmark-regression-baseline: \{"model":"test cpu","n":8,"baseline":200,"limit":[\d.]+\} -->/);
  assert.equal(startup.state, "closed");
  assert.deepEqual(startup.comments, [
    "Closed: this was the time at N = 1, which is now watched by feature-cost/n1/run and feature-cost/n1/check. " +
      "This feature's cost above N = 1 had not risen on the run this issue opened on.",
  ]);
});

test("an issue with no baseline opened on the second run of one commit is judged as of that run", async () => {
  const again = sweep(11, slow).map((record) => ({ ...record, commit: "c10" }));
  const records = [...sweeps(0, 10), ...sweep(10), ...again];
  const client = fakeClient([{ ...legacy(1, "feature-cost/alpha/run", 10), created_at: openedAfter(measuredAt(11)) }]);
  const result = await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(
    result.outcomes.filter((outcome) => outcome.number === 1).map((outcome) => outcome.action),
    ["marked", "commented"],
  );
  assert.equal(client.issues[0].state, "open");
});

test("an issue that can no longer be judged is closed, saying why", async () => {
  const records = [...sweeps(0, 10), ...sweep(10, slow)];
  const client = await opened(records);
  client.issues.push({ ...legacy(9, "feature-cost/beta/run", 99), state: "open", comments: [] });
  records.push(...sweeps(11, 30).filter((record) => record.feature !== "alpha"));
  await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(
    client.issues.map((i) => [i.state, i.comments.at(-1)]),
    [
      [
        "closed",
        "Closed as no longer judgeable: none of the newest 30 runs measured `alpha` at N = 8 or failed at or below that size.",
      ],
      ["closed", "Closed as unjudgeable: the run this issue opened on is not in the history."],
    ],
  );
});

test("a comparison issue closes by the same recovery rule", async () => {
  const records = [...steady(10), comparisonRun(10, { teloCpu: 1.15 })];
  const { client } = await check({ "comparison.jsonl": records });
  records.push(comparisonRun(11), comparisonRun(12), comparisonRun(13));
  await check({ "comparison.jsonl": records }, client);
  assert.equal(client.issues[0].state, "closed");
  assert.match(client.issues[0].comments.at(-1), /^Recovered: the median of the last 3 runs on test cpu is 2\.0/);
});

test("an issue for a smaller first failing size closes once the size is reached again", async () => {
  const at = (index, limit) => featureRun(index, limit ? { limit, sizes: [1, 2, 4] } : {});
  const records = [...Array.from({ length: 10 }, (_, i) => at(i)), at(10, 8)];
  const { client } = await check({ "feature-cost.jsonl": records });
  records.push(at(11), at(12), at(13));
  await check({ "feature-cost.jsonl": records }, client);
  assert.equal(client.issues[0].state, "closed");
});

test("a dry run plans every action and writes nothing", async () => {
  const records = [...sweeps(0, 10), ...sweep(10, slow)];
  const directory = history({ "feature-cost.jsonl": records });
  const client = fakeClient([legacy(1, "feature-cost/beta/run", 10)]);
  const before = structuredClone(client.issues);
  try {
    const result = await run({ history: directory, client, dryRun: true });
    assert.deepEqual(result.actions.map((a) => [a.type, a.key]), [
      ["close", "feature-cost/beta/run"],
      ["open", "feature-cost/alpha/run"],
    ]);
    assert.deepEqual(client.issues, before);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// An issue already open with a recorded baseline, opened on run `index`.
const marked = (number, key, recorded, index) => ({
  number,
  created_at: openedAfter(measuredAt(index)),
  body: `<!-- benchmark-regression: ${key} -->\n<!-- benchmark-regression-baseline: ${JSON.stringify(recorded)} -->`,
});

const importDepthIssues = () =>
  fakeClient(
    ["run", "check"].map((timing, i) =>
      marked(i + 1, `feature-cost/importDepth/${timing}`, { model: "test cpu", n: 256, baseline: 200, limit: 250 }, 0),
    ),
  );

// One importDepth run: its cost above N = 1 at every size it completed, and where it failed.
function importDepth(index, { sizes = [1, 4, 16, 64], failedAt, cost = 200 } = {}) {
  const at = (n) => spread(1000 + (n === 1 ? 0 : cost));
  return {
    commit: `c${index}`,
    measuredAt: measuredAt(index),
    host: { model: "test cpu" },
    feature: "importDepth",
    sizes: sizes.map((n) => ({ n, runWarmMs: at(n), checkWarmMs: at(n) })),
    ...(failedAt ? { firstFailure: { n: failedAt, code: "ERR_BENCHMARK_BOOT_FAILED", message: "hung" } } : {}),
  };
}

const importDepths = (from, count, options) => Array.from({ length: count }, (_, i) => importDepth(from + i, options));
const complete = { sizes: [1, 4, 16, 64, 256] };
const states = (client) => client.issues.map((i) => i.state);

test("deleting the oldest half of the history, opening run included, changes no recovery verdict", async () => {
  const records = [...sweeps(0, 10), ...sweep(10, slow)];
  const whole = await opened(records);
  const halved = await opened(records);
  const newerHalf = () => records.slice(records.length / 2);

  records.push(...sweeps(11, 15, slow));
  await check({ "feature-cost.jsonl": records }, whole);
  await check({ "feature-cost.jsonl": newerHalf() }, halved);
  assert.ok(newerHalf()[0].measuredAt > measuredAt(10));
  assert.deepEqual([states(whole), states(halved)], [["open"], ["open"]]);

  records.push(...sweeps(26, 3));
  await check({ "feature-cost.jsonl": records }, whole);
  await check({ "feature-cost.jsonl": newerHalf() }, halved);
  assert.deepEqual([states(whole), states(halved)], [["closed"], ["closed"]]);
  assert.deepEqual(halved.issues[0].comments, whole.issues[0].comments);
});

test("runs from before an issue opened never close it, however late its feature entered the history", async () => {
  const records = [
    ...sweeps(0, 20).filter((record) => record.feature !== "alpha"),
    ...sweeps(20, 10),
    ...sweep(30, slow),
  ];
  const client = await opened(records);
  records.push(...sweeps(31, 2));
  await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(openKeys(client), ["feature-cost/alpha/run"]);
});

test("two runs of one commit on one model count as two runs", async () => {
  const again = (index, keep = () => true) =>
    sweep(index).filter(keep).map((record) => ({ ...record, commit: "c11" }));
  const records = [...sweeps(0, 10), ...sweep(10, { startup: 1300 })];
  const client = await opened(records);

  // No feature repeats between these, so only measuredAt tells the runs apart: none covers all three features.
  for (const index of [11, 13, 15]) {
    records.push(...again(index, (r) => r.feature === "alpha"), ...again(index + 1, (r) => r.feature !== "alpha"));
  }
  await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(states(client), ["open", "open"]);

  records.push(...again(17), ...again(18), ...again(19));
  await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(states(client), ["closed", "closed"]);
});

test("a history of 12 runs closes nothing as unjudgeable", async () => {
  const client = importDepthIssues();
  const records = sweeps(1, 12).filter((record) => record.feature === "alpha");
  await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(states(client), ["open", "open"]);
});

test("30 runs failing at the recorded size leave the cost issues open", async () => {
  const client = importDepthIssues();
  const result = await check({ "feature-cost.jsonl": importDepths(1, 30, { failedAt: 256 }) }, client);
  assert.deepEqual(states(client), ["open", "open"]);
  assert.deepEqual(result.outcomes, []);
});

test("30 runs that never attempt the recorded size close the cost issues, saying so", async () => {
  const client = importDepthIssues();
  await check({ "feature-cost.jsonl": importDepths(1, 30) }, client);
  assert.deepEqual(states(client), ["closed", "closed"]);
  assert.deepEqual(client.issues[0].comments, [
    "Closed as no longer judgeable: none of the newest 30 runs measured `importDepth` at N = 256 or failed at or below that size.",
  ]);
});

test("a failure below the recorded size counts as above the limit", async () => {
  const client = importDepthIssues();
  const records = [...importDepths(1, 3, complete), ...importDepths(4, 2, { sizes: [1, 4, 16], failedAt: 64 })];
  await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(states(client), ["open", "open"]);

  records.push(...importDepths(6, 1, complete), ...importDepths(7, 1, complete));
  await check({ "feature-cost.jsonl": records }, client);
  assert.deepEqual(states(client), ["closed", "closed"]);
});

test("three runs completing the recorded size close the issue only within the limit", async () => {
  const above = importDepthIssues();
  await check({ "feature-cost.jsonl": importDepths(1, 3, { ...complete, cost: 300 }) }, above);
  assert.deepEqual(states(above), ["open", "open"]);

  const within = importDepthIssues();
  await check({ "feature-cost.jsonl": importDepths(1, 3, complete) }, within);
  assert.deepEqual(states(within), ["closed", "closed"]);
  assert.match(within.issues[0].comments[0], /^Recovered: the median of the last 3 runs on test cpu is 200\.0 ms/);
});

test("a figure at N = 1 stays open while a covered feature fails there, and closes once one is gone", async () => {
  const issue = () =>
    fakeClient([
      marked(1, "feature-cost/n1/run", { model: "test cpu", n: 1, features: ["alpha", "beta"], baseline: 1000, limit: 1150 }, 0),
    ]);
  const failing = sweeps(1, 30).map((record) =>
    record.feature === "beta"
      ? { ...record, sizes: [], firstFailure: { n: 1, code: "ERR_BENCHMARK_BOOT_FAILED", message: "hung" } }
      : record,
  );
  const open = issue();
  await check({ "feature-cost.jsonl": failing }, open);
  assert.deepEqual(states(open), ["open"]);

  const gone = issue();
  await check({ "feature-cost.jsonl": sweeps(1, 30).filter((record) => record.feature !== "beta") }, gone);
  assert.deepEqual(gone.issues[0].comments, [
    "Closed as no longer judgeable: none of the newest 30 runs measured or failed at N = 1 for every feature this figure covers.",
  ]);
});
