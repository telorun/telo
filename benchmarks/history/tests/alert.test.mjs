import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { githubClient, run } from "../alert.mjs";

const spread = (median) => ({ median, min: median, max: median, cv: 0 });

const MB = 1e6;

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
    teloVersion: "0.1.0",
    host: { model },
    workloadResults: [...both("leads"), ...extra.flatMap(both)],
  };
}

function featureRun(index, { limit, sizes = [1, 2, 4, 8], runMs = 100, model = "test cpu" } = {}) {
  return {
    commit: `c${index}`,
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

function fakeClient() {
  const issues = [];
  return {
    issues,
    async findOpen(text) {
      return issues.find((i) => i.body.includes(text))?.number ?? null;
    },
    async create(issue) {
      issues.push({ ...issue, number: issues.length + 1, comments: [] });
      return issues.length;
    },
    async comment(number, body) {
      issues.find((i) => i.number === number).comments.push(body);
    },
  };
}

const check = async (files, client = fakeClient()) => {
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
  await assert.rejects(client.findOpen("x"), /GitHub GET .* failed \(403\): forbidden/);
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
